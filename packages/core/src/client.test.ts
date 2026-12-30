import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { transition } from "./assign.js";
import { claimForClient, claimOneForClient, clientWorking, parseSubagent, pickSubagent, subagentTitle, type ClientConnector } from "./client.js";
import { finishCommands, mshCommand } from "./commands.js";
import { readCursor } from "./cursor.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { describeSignal } from "./members.js";
import { runnerModelEnv } from "./model.js";
import { deriveState } from "./state.js";
import { holderOf } from "./node-state.js";
import { Store } from "./store.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr client-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("handing lead nodes to a client's subagents", () => {
  it("releases every acquired claim when the second dispatch fails", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" }, b: { agent: "B" }, c: { agent: "C" } } } });
    await runWorker(store);
    const calls: string[] = [];
    const connector: ClientConnector = {
      name: "test", description: "", guide: "", envMarkers: [], setupFiles: () => ({}), hint: () => "",
      dispatch(task) {
        calls.push(task.id);
        if (calls.length === 2) throw new Error("dispatch failed");
        return { prompt: task.prompt };
      },
    };
    expect(() => claimForClient(store, connector, { ctx: { root } })).toThrow("dispatch failed");
    expect(calls).toEqual(["a", "b"]);
    const events = store.events();
    expect(events.filter(e => e.type === "release").flatMap(e => e.ids)).toEqual(calls);
    expect([...deriveState(events).nodes.values()].map(n => n.status)).toEqual(["ready", "ready", "ready"]);
  });

  it("releases a failed single dispatch without touching another claim or taking a runner's node", () => {
    store.append({ type: "plan", graph: { version: 1, nodes: {
      held: { agent: "already assigned" }, target: { agent: "dispatch me" }, worker: { agent: "headless", runner: "codex" },
    } } });
    for (const id of ["held", "target", "worker"]) store.append({ type: "ready", id, key: id });
    const [held] = claimForClient(store, "codex", { limit: 1 });
    const connector: ClientConnector = {
      name: "test", description: "", guide: "", envMarkers: [], setupFiles: () => ({}), hint: () => "",
      dispatch() { throw new Error("dispatch failed"); },
    };
    const claim = (only: string) => claimOneForClient(store, connector, { only, ctx: { root } });
    expect(claim("worker")).toBeNull();
    expect(() => claim("target")).toThrow("dispatch failed");
    const events = store.events();
    expect(events.filter(e => e.type === "release").flatMap(e => e.ids)).toEqual(["target"]);
    const nodes = deriveState(events).nodes;
    expect(nodes.get("held")).toMatchObject({ status: "claimed", claimToken: held!.claim });
    expect(nodes.get("target")?.status).toBe("ready");
  });

  it("gives the subagent a claim-specific snapshot of long upstream results", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: {
      a: { agent: "collect", result: "text" }, b: { agent: "review", needs: ["a"] },
    } } });
    await runWorker(store);
    const [a] = claimForClient(store, "codex");
    const result = { text: "x".repeat(5000) + "END" };
    completeAgent(store, "a", { claim: a!.claim, summary: "collected", result });
    await runWorker(store);
    const [b] = claimForClient(store, "codex");
    const path = join(store.runDir("b"), `upstream-${b!.claim}.json`);
    expect(b!.prompt).toContain(path);
    expect(b!.prompt).not.toContain("END");
    expect(JSON.parse(readFileSync(path, "utf8")).a.result).toEqual(result);
  });

  it("claims every ready lead node at once, each with a prompt that finishes its own assignment", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        nodes: {
          a: { agent: "do a\nmore detail", model: "fast" },
          b: { title: "Write\n  the b report", agent: "do b", result: "{ n: number }" },
          after: { agent: "after a", needs: ["a"] },
        },
      },
    });
    await runWorker(store, { pollMs: 20 });
    const tasks = claimForClient(store, "claude-code");
    // 준비된 리드 몫 전부. 의존이 남은 노드는 아직 아니다.
    expect(tasks.map((t) => t.id).sort()).toEqual(["a", "b"]);
    const a = tasks.find((t) => t.id === "a")!;
    expect(a).toMatchObject({ title: "do a", model: "fast" });
    // 서브에이전트는 다른 폴더·다른 그래프 환경에서 불러도 이 프로젝트와 그래프를 가리키는 명령을 받는다.
    expect(a.prompt).toContain(`msh -C '${store.root}' -g main done a --claim ${a.claim} --summary "..."`);
    expect(a.prompt).toContain(`fail a --claim ${a.claim}`);
    expect(a.prompt).not.toContain("DONE\n");
    const b = tasks.find((t) => t.id === "b")!;
    // title이 있으면 지시문 대신 그것이 이름이다 (한 줄로). id는 명령에 쓰므로 함께 남긴다.
    expect(b.title).toBe("Write the b report");
    expect(subagentTitle(b)).toBe("msh b: Write the b report");
    expect(subagentTitle({ id: "b", title: "b" })).toBe("msh b");
    expect(b.prompt).toContain('step ("b": Write the b report)');
    expect(b.prompt).toMatch(new RegExp(`--result-file '[^']*result-${b.claim.slice(0, 12)}\\.json'`));

    const state = deriveState(store.events());
    expect(state.nodes.get("a")).toMatchObject({ status: "claimed", claimClient: "claude-code" });
    expect(holderOf(state.nodes.get("a")!)).toBe("claude-code subagent");
    expect(clientWorking(state)).toBe(true);
    // 서브에이전트가 쥔 동안 msh wait는 idle로 깨우지 않는다.
    expect(pollWait(store, store.events().length, Date.now() + 60_000)).toBeNull();
    expect(claimForClient(store, "claude-code")).toEqual([]);

    // 서브에이전트가 받은 토큰으로 끝내면 다음 노드가 리드 몫으로 준비된다.
    completeAgent(store, "a", { claim: a.claim, summary: "did a" });
    completeAgent(store, "b", { claim: b.claim, summary: "did b", result: { n: 1 } });
    await runWorker(store, { pollMs: 20 });
    expect(deriveState(store.events()).nodes.get("after")?.status).toBe("ready");
  });
});

describe("waiting with ready nodes and busy subagents", () => {
  const wait = () => pollWait(store, readCursor(store), Date.now() + 60_000);
  const plan = (nodes: Record<string, Record<string, unknown>>) => store.append({ type: "plan", graph: { version: 1, nodes } });

  it("reports a failure after the ready node it came with is handed over", async () => {
    plan({ a: { agent: "A" }, b: { agent: "B" }, c: { agent: "C" }, "test-a": { run: "exit 1", needs: ["a"] } });
    await runWorker(store);
    const [a] = claimForClient(store, "codex", { limit: 2 });
    completeAgent(store, "a", { claim: a!.claim, summary: "ok" });
    await runWorker(store);

    expect(wait()).toMatchObject({ reason: "agent", failedRequired: ["test-a"] });
    claimForClient(store, "codex");
    expect(wait()?.reason).toBe("failed");
    expect(wait()).toBeNull();
  });

  it("drops the held-back failure when it was fixed before the next wait", async () => {
    plan({ a: { agent: "A" }, bad: { run: "exit 1" } });
    await runWorker(store);
    expect(wait()?.reason).toBe("agent");
    claimForClient(store, "codex");
    applyEdits(store, [{ op: "remove", id: "bad" }]);
    expect(wait()).toBeNull();
  });

  it("keeps a budget notice that arrived with a ready node", () => {
    plan({ a: { agent: "A" }, b: { agent: "B", runner: "codex" } });
    store.append({ type: "ready", id: "a", key: "a" });
    store.append({ type: "budget", reason: "agentRuns", limit: { agentRuns: 1 }, spent: { usd: 0, runs: 1 } });
    expect(wait()?.reason).toBe("agent");
    claimForClient(store, "codex");
    expect(wait()?.reason).toBe("budget");
  });

  it("does not wake for nodes left over while every slot is taken, until one frees up", async () => {
    plan({ a: { agent: "A" }, b: { agent: "B" }, c: { agent: "C" }, d: { agent: "D" } });
    await runWorker(store);
    const [a] = claimForClient(store, "codex", { limit: 2 });
    expect(wait()).toBeNull();
    expect(pollWait(store, readCursor(store), 0)).toMatchObject({ reason: "timeout", waitingForSlot: ["c", "d"] });

    completeAgent(store, "a", { claim: a!.claim, summary: "ok" });
    expect(wait()).toMatchObject({ reason: "agent", waitingForSlot: [] });
    const [c] = claimForClient(store, "codex", { limit: 1 });
    expect(wait()).toBeNull();
    transition(store, { type: "revoke", ids: [c!.id], reason: "test" });
    expect(wait()?.reason).toBe("agent");
  });

  it("still reports a failure while the slots are full", async () => {
    plan({ a: { agent: "A" }, b: { agent: "B" }, bad: { run: "sleep 0.2; exit 1" } });
    await runWorker(store, { pollMs: 20 });
    claimForClient(store, "codex", { limit: 1 });
    expect(wait()?.reason).toBe("failed");
    expect(wait()).toBeNull();
  });

  it("wakes for a node that becomes ready when nothing was left over", () => {
    plan({ a: { agent: "A" }, b: { agent: "B" } });
    store.append({ type: "ready", id: "a", key: "a" });
    claimForClient(store, "codex");
    expect(wait()).toBeNull();
    store.append({ type: "ready", id: "b", key: "b" });
    expect(wait()?.reason).toBe("agent");
  });
});

describe("a subagent that ends without a result", () => {
  const MIN = 60_000;
  afterEach(() => vi.useRealTimers());

  it("wakes the lead once after 10 minutes and again each time the held time doubles", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now();
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" }, b: { run: "true", needs: ["a"] } } } });
    store.append({ type: "ready", id: "a", key: "a" });
    const [a] = claimForClient(store, "claude-code");
    const at = (min: number) => {
      vi.setSystemTime(t0 + min * MIN);
      return pollWait(store, store.events().length, Date.now() + MIN);
    };
    expect(at(9)).toBeNull();
    const first = at(11)!;
    expect(first.reason).toBe("long-claim");
    expect(first.signals).toMatchObject([{ kind: "long-claim", node: "a", client: "claude-code", heldSec: 660 }]);
    // 배정은 그대로이고, 토큰은 내보내지 않는다.
    expect(first.state.nodes.get("a")).toMatchObject({ status: "claimed", claimToken: a!.claim });
    expect(JSON.stringify(first.signals)).not.toContain(a!.claim);
    expect(describeSignal(first.signals[0]!)).toContain("held by a claude-code subagent for 11m");
    expect(at(19)).toBeNull();
    expect(at(21)?.reason).toBe("long-claim");
    expect(at(39)).toBeNull();
    expect(at(41)?.reason).toBe("long-claim");

    // 다시 넘긴 배정은 처음부터 센다.
    transition(store, { type: "revoke", ids: ["a"], reason: "test" });
    claimForClient(store, "claude-code");
    expect(at(50)).toBeNull();
    expect(at(52)?.reason).toBe("long-claim");
  });

  it("does not report nodes the lead holds itself", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" } } } });
    store.append({ type: "ready", id: "a", key: "a" });
    claimNext(store);
    vi.setSystemTime(Date.now() + 60 * MIN);
    expect(pollWait(store, store.events().length, Date.now() + MIN)?.reason).toBe("idle");
  });
});

describe("finish commands", () => {
  it("pins the project and graph only when given a target", () => {
    const task = { id: "x", claim: "tok", result: "json" };
    expect(finishCommands({ id: "x" })).toBeNull();
    expect(finishCommands(task)!.done).toBe(`${mshCommand("done x --claim tok")} --summary "..." --result-file result.json`);
    expect(finishCommands(task, { root: "/p q", graph: "review team", resultPath: "/r.json" })!.fail).toBe(`msh -C '/p q' -g 'review team' fail x --claim tok --reason "..."`);
  });
});

describe("model env for built-in runners", () => {
  it("maps tiers per runner and clears what does not apply", () => {
    expect(runnerModelEnv("claude", "deep")).toEqual({ MSHR_MODEL_TIER: "deep", MSHR_MODEL: "opus", MSHR_REASONING_EFFORT: "" });
    expect(runnerModelEnv("codex", "fast")).toEqual({ MSHR_MODEL_TIER: "fast", MSHR_MODEL: "", MSHR_REASONING_EFFORT: "low" });
    expect(runnerModelEnv("mine", "fast")).toEqual({ MSHR_MODEL_TIER: "fast", MSHR_MODEL: "", MSHR_REASONING_EFFORT: "" });
    expect(runnerModelEnv("claude", "claude-sonnet-5-5")).toEqual({ MSHR_MODEL_TIER: "", MSHR_MODEL: "claude-sonnet-5-5", MSHR_REASONING_EFFORT: "" });
    expect(runnerModelEnv("claude", undefined)).toEqual({ MSHR_MODEL_TIER: "", MSHR_MODEL: "", MSHR_REASONING_EFFORT: "" });
  });
});

describe("subagent choices", () => {
  it("accepts a plain name or a partial tier map, falling back through default", () => {
    expect(pickSubagent("", "fast")).toBeUndefined();
    expect(pickSubagent(parseSubagent("  my-agent  "), "deep")).toBe("my-agent");
    const map = parseSubagent(" fast = quick , default = agent=v2 ");
    expect(map).toEqual({ fast: "quick", default: "agent=v2" });
    expect(pickSubagent(map, "fast")).toBe("quick");
    expect(pickSubagent(map, "deep")).toBe("agent=v2");
    expect(pickSubagent({ fast: "quick" }, "deep")).toBeUndefined();
  });

  it.each([" ", "quick=x", "constructor=x", "fast= ", "fast=a,", "fast=a,deep", "fast=a,fast=b"])("rejects %j", raw => {
    expect(() => parseSubagent(raw)).toThrow(/subagent/);
  });
});
