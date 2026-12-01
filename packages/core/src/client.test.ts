import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent, failAgent, observeAssignment } from "./agent.js";
import { patchGraph } from "./patch.js";
import { claimForClient, clientTask, releaseExpired } from "./client.js";
import { runWorker } from "./engine.js";
import { validateGraph } from "./graph.js";
import { modelChoice } from "./model.js";
import { resolveRunner } from "./runners.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-client-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const graph: GraphSpec = {
  version: 1,
  nodes: {
    spec: { run: "echo spec ready" },
    a: { agent: "Implement part A", needs: ["spec"], model: "fast" },
    b: { agent: "Implement part B\nwith details", needs: ["spec"], result: "{ files: string[] }" },
    join: { agent: "Review both", needs: ["a", "b"], model: "deep" },
  },
};

describe("client connectors (subagents)", () => {
  it("claims every ready lead node at once, each with a prompt that ends in msh done", async () => {
    expect(validateGraph(graph)).toEqual([]);
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const tasks = claimForClient(store, { as: "claude-code", msh: "msh -g api" });
    expect(tasks.map((t) => t.id).sort()).toEqual(["a", "b"]);
    const a = tasks.find((t) => t.id === "a")!;
    expect(a).toMatchObject({ title: "Implement part A", model: "fast" });
    expect(a.prompt).toContain("spec ready");
    expect(a.prompt).toContain(`MSHR_ROOT=${root} msh -g api done a --claim ${a.claim}`);
    expect(a.claim).toBeDefined();
    expect(a.prompt).not.toContain("Do not run msh commands.");
    const b = tasks.find((t) => t.id === "b")!;
    expect(b.title).toBe("Implement part B");
    expect(b.prompt).toMatch(/msh -g api done b --claim \S+ --summary .* --result-file .*result-\S+\.json/);
    const state = deriveState(store.events());
    expect(state.nodes.get("a")).toMatchObject({ status: "claimed", claimedBy: "claude-code", claimOwner: "client" });
    expect(state.nodes.get("a")!.claimUntil).toBeDefined();
    // 다시 불러도 이미 넘긴 노드는 안 나온다
    expect(claimForClient(store)).toEqual([]);
    completeAgent(store, "a", { summary: "A done" });
    completeAgent(store, "b", { summary: "B done", result: { files: ["b.ts"] } });
    await runWorker(store, { pollMs: 20 });
    const [join] = claimForClient(store);
    expect(join).toMatchObject({ id: "join", model: "deep" });
    expect(join!.prompt).toContain("A done");
  });

  it("puts a node back when its subagent does not finish before the lease ends", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    claimForClient(store, { leaseMinutes: 1 });
    expect(releaseExpired(store)).toEqual([]);
    expect(releaseExpired(store, Date.now() + 2 * 60_000).sort()).toEqual(["a", "b"]);
    expect(deriveState(store.events()).nodes.get("a")!.status).toBe("ready");
    // 기한 없이 claim하면 풀리지 않는다
    claimForClient(store, { leaseMinutes: 0 });
    expect(releaseExpired(store, Date.now() + 10 * 24 * 3600_000)).toEqual([]);
  });

  it("ignores a late result or failure from a subagent whose claim was handed to another", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const firstAll = claimForClient(store, { leaseMinutes: 1 });
    const first = firstAll.find((t) => t.id === "a")!;
    releaseExpired(store, Date.now() + 2 * 60_000);
    const secondAll = claimForClient(store);
    const second = secondAll.find((t) => t.id === "a")!;
    expect(second.claim).not.toBe(first.claim);
    // b는 결과를 넘기는 노드: 배정마다 결과 파일이 달라 늦게 쓴 이전 담당자가 새 결과를 덮지 않는다
    const resultFile = (tasks: typeof firstAll) => /--result-file (\S+)/.exec(tasks.find((t) => t.id === "b")!.prompt)?.[1];
    expect(resultFile(firstAll)).toMatch(/result-[0-9a-f-]{12}\.json$/);
    expect(resultFile(secondAll)).not.toBe(resultFile(firstAll));
    expect(() => claimForClient(store, { leaseMinutes: Number.NaN })).toThrow(/lease must be a number/);
    expect(() => completeAgent(store, "a", { summary: "old", claim: first.claim })).toThrow(/no longer assigned to you/);
    expect(() => failAgent(store, "a", { reason: "old gave up", claim: first.claim })).toThrow(/no longer assigned to you/);
    expect(deriveState(store.events()).nodes.get("a")!.status).toBe("claimed");
    // 이벤트가 끼어들어도 상태는 지금 claim의 결과만 받는다
    store.append({ type: "finish", id: "a", status: "failed", summary: "raced", claim: first.claim! });
    expect(deriveState(store.events()).nodes.get("a")!.status).toBe("claimed");
    completeAgent(store, "a", { summary: "new", claim: second.claim });
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "succeeded", summary: "new" });
  });

  it("writes no cache entry when the node is handed over between the claim check and the record", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const first = claimForClient(store, { leaseMinutes: 1 }).find((t) => t.id === "a")!;
    const key = deriveState(store.events()).nodes.get("a")!.key!;
    const oldOut = join(root, "old.txt");
    writeFileSync(oldOut, "A's late full output\n");
    // 검사 직후, finish가 기록되기 전에 기한 만료와 재배정이 끼어든다
    const append = store.append.bind(store);
    // 결과를 만드는 동안(잠금을 얻기 직전) 기한 만료와 재배정이 끼어든다.
    writeFileSync(store.logPath("a"), "B's full output\n");
    const withLock = store.withLock.bind(store);
    let injected = false;
    store.withLock = ((fn: () => unknown) => {
      if (!injected) {
        injected = true;
        store.append({ type: "release", ids: ["a"], reason: "expired" });
        store.append({ type: "claim", id: "a", token: "someone-else", owner: "client" });
      }
      return withLock(fn);
    }) as typeof store.withLock;
    expect(() => completeAgent(store, "a", { summary: "old", outputFile: oldOut, claim: first.claim })).toThrow(/reassigned or changed/);
    store.withLock = withLock;
    expect(store.cacheGet(key)).toBeNull();
    // 이전 담당자의 출력은 노드 로그에 섞이지 않고, 시도별 임시 로그도 남지 않는다
    expect(readFileSync(store.logPath("a"), "utf8")).toBe("B's full output\n");
    expect(readdirSync(store.runDir("a")).filter((f) => f.startsWith("log-"))).toEqual([]);
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "claimed", claimToken: "someone-else" });
  });

  it("refuses a token-less done or fail when the node changed while it was being recorded", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    claimForClient(store);
    const key = deriveState(store.events()).nodes.get("a")!.key!;
    // 결과를 만드는 동안(잠금 전) 노드가 교체·재배정되는 상황: 잠금을 얻기 직전에 끼워 넣는다.
    const withLock = store.withLock.bind(store);
    let inject: (() => void) | undefined;
    store.withLock = ((fn: () => unknown) => {
      inject?.();
      inject = undefined;
      return withLock(fn);
    }) as typeof store.withLock;
    inject = () => {
      store.append({ type: "release", ids: ["a"] });
      store.append({ type: "claim", id: "a", token: "new-assignee", owner: "client" });
    };
    expect(() => completeAgent(store, "a", { summary: "from the old task" })).toThrow(/reassigned or changed/);
    expect(store.cacheGet(key)).toBeNull();
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "claimed", claimToken: "new-assignee" });
    // 실패 보고와 다시 평가(msh run)가 겹친 경우: 기록되지 않았으면 오류로 알린다
    inject = () => store.append({ type: "reset" });
    expect(() => failAgent(store, "b", { reason: "gave up" })).toThrow(/was not recorded|reassigned or changed/);
    store.withLock = withLock;
  });

  it("builds the subagent's msh commands for the store's own graph", async () => {
    process.env.MSHR_GRAPH = "api";
    const named = Store.init(root);
    delete process.env.MSHR_GRAPH;
    expect(named.graph).toBe("api");
    named.append({ type: "plan", graph });
    await runWorker(named, { pollMs: 20 });
    const [task] = claimForClient(named);
    expect(task!.prompt).toContain(" msh -g api done ");
  });

  it("checks the assignment the caller saw first, and leaves a node retryable when writing the cache fails", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    claimForClient(store);
    // CLI가 결과 파일을 읽는 사이 노드가 다시 넘어간 경우: 처음 본 배정을 넘기면 거절된다
    const seen = observeAssignment(deriveState(store.events()), "a")!;
    store.append({ type: "release", ids: ["a"] });
    store.append({ type: "claim", id: "a", token: "new-assignee", owner: "client" });
    expect(() => completeAgent(store, "a", { summary: "old", seen })).toThrow(/reassigned or changed/);
    expect(() => failAgent(store, "a", { reason: "old", seen })).toThrow(/reassigned or changed/);
    // 캐시 쓰기가 실패하면(디스크 부족 등) finish를 남기지 않는다: 노드는 아직 claimed이고 다시 done할 수 있다
    const cachePut = store.cachePut.bind(store);
    store.cachePut = () => {
      throw new Error("ENOSPC");
    };
    expect(() => completeAgent(store, "b", { summary: "B", result: { files: [] } })).toThrow(/ENOSPC/);
    expect(deriveState(store.events()).nodes.get("b")!.status).toBe("claimed");
    store.cachePut = cachePut;
    completeAgent(store, "b", { summary: "B", result: { files: [] } });
    expect(deriveState(store.events()).nodes.get("b")!.status).toBe("succeeded");
  });

  it("treats a node that became ready again (rerun --note) as a different assignment", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    // a는 아무도 claim하지 않은 ready 상태. 리드가 결과를 만드는 사이 rerun --note로 같은 키의 ready가 다시 온다.
    const seen = observeAssignment(deriveState(store.events()), "a")!;
    patchGraph(store, [{ op: "rerun", id: "a", note: "use the new API" }]);
    await runWorker(store, { pollMs: 20 });
    const now = observeAssignment(deriveState(store.events()), "a")!;
    expect(now).toMatchObject({ status: "ready", key: seen.key, token: seen.token });
    expect(now.epoch).not.toBe(seen.epoch);
    expect(() => completeAgent(store, "a", { summary: "ignored the note", seen })).toThrow(/reassigned or changed/);
    expect(() => failAgent(store, "a", { reason: "x", seen })).toThrow(/reassigned or changed/);
  });

  it("applies a member's worktree only while the assignment it saw still holds", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    claimForClient(store);
    const seen = observeAssignment(deriveState(store.events()), "a")!;
    store.withLock(() => {
      store.append({ type: "release", ids: ["a"] });
      store.append({ type: "claim", id: "a", token: "other", owner: "member", by: "t-dev-2" });
    });
    const calls: string[] = [];
    const holder = (holds: boolean, apply: () => { ok: true } | { ok: false; reason: string } = () => ({ ok: true })) => ({
      holds: () => (calls.push("holds"), holds),
      apply: () => (calls.push("apply"), apply()),
      release: () => void calls.push("release"),
    });
    expect(() => completeAgent(store, "a", { summary: "old", seen, holder: holder(true) })).toThrow(/reassigned or changed/);
    expect(calls).toEqual([]);
    // 배정이 그대로면 반영하고, 반영이 실패하면 그 이유로 실패 처리한 뒤 쥔 쪽을 풀어 준다
    const seenB = observeAssignment(deriveState(store.events()), "b")!;
    const r = completeAgent(store, "b", { summary: "B", result: { files: [] }, seen: seenB, holder: holder(true, () => ({ ok: false, reason: "conflict in b.ts" })) });
    expect(r.failed).toBe("conflict in b.ts");
    expect(calls).toEqual(["holds", "apply", "release"]);
    expect(deriveState(store.events()).nodes.get("b")).toMatchObject({ status: "failed", summary: "conflict in b.ts" });
    // 쥔 쪽이 지금 다른 일을 하고 있으면(holds가 false) 반영도 해제도 하지 않고 완료만 기록한다
    calls.length = 0;
    completeAgent(store, "b", { summary: "B by hand", result: { files: [] }, holder: holder(false) });
    expect(calls).toEqual(["holds"]);
    expect(deriveState(store.events()).nodes.get("b")!.status).toBe("succeeded");
  });

  it("fixes cwd and model with the instruction at claim time", async () => {
    const g: GraphSpec = { version: 1, nodes: { x: { agent: "old task", cwd: "old", model: "fast" } } };
    store.append({ type: "plan", graph: g });
    await runWorker(store, { pollMs: 20 });
    const task = claimNext(store, { owner: "client" })!;
    patchGraph(store, [{ op: "replace", id: "x", node: { agent: "new task", cwd: "new", model: "deep" } }]);
    const ct = clientTask(store, task);
    expect(ct).toMatchObject({ model: "fast" });
    expect(ct.prompt).toContain("old task");
    expect(ct.prompt).toContain(`Working directory: ${join(root, "old")}`);
  });

  it("puts back every node of a batch when handing one over fails", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const runDir = store.runDir.bind(store);
    store.runDir = (id: string) => {
      if (id === "b") throw new Error("EACCES");
      return runDir(id);
    };
    expect(() => claimForClient(store, { leaseMinutes: 0 })).toThrow(/EACCES/);
    store.runDir = runDir;
    const st = deriveState(store.events());
    expect([st.nodes.get("a")!.status, st.nodes.get("b")!.status]).toEqual(["ready", "ready"]);
  });

  it("does not release a claim that was handed over again after the expiry it saw", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const first = claimForClient(store, { leaseMinutes: 1 }).find((t) => t.id === "a")!;
    // 두 프로세스가 같은 만료를 본다: 하나가 먼저 풀고, B가 다시 claim한 뒤, 다른 하나의 해제가 늦게 들어온다.
    const late = { type: "release" as const, ids: ["a"], reason: "late", tokens: { a: first.claim! } };
    releaseExpired(store, Date.now() + 2 * 60_000);
    const second = claimForClient(store).find((t) => t.id === "a")!;
    store.append(late);
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "claimed", claimToken: second.claim });
  });

  it("maps model tiers for the built-in runners without changing the command when no model is set", () => {
    expect(modelChoice(undefined, {})).toEqual({ tier: "default" });
    expect(modelChoice("fast", { fast: { model: "haiku" } })).toEqual({ tier: "fast", model: "haiku" });
    expect(modelChoice("gpt-9", {})).toEqual({ model: "gpt-9" });
    const g: GraphSpec = { version: 1, nodes: {} };
    expect(resolveRunner(g, "claude")!.command).not.toContain("--model");
    expect(resolveRunner(g, "claude", "default")!.command).not.toContain("--model");
    expect(resolveRunner(g, "claude", "deep")!.command).toContain("--model opus");
    expect(resolveRunner(g, "codex", "fast")!.command).toContain("model_reasoning_effort=low");
    expect(resolveRunner(g, "codex", "o-model")!.command).toContain("-m o-model");
    expect(validateGraph({ version: 1, nodes: { x: { run: "true", model: "fast" } } })[0]?.message).toMatch(/only applies to agent/);
  });
});

describe("graph lock", () => {
  const lockDir = () => join(store.dir, "graph.lock");
  const plant = (owner: object, ageMs = 0) => {
    mkdirSync(lockDir());
    writeFileSync(join(lockDir(), "owner.json"), JSON.stringify(owner));
    if (ageMs) {
      const t = new Date(Date.now() - ageMs);
      utimesSync(lockDir(), t, t);
    }
  };

  it("does not take a lock from a live owner, however old it is", () => {
    plant({ pid: process.ppid, host: hostname(), id: "live" }, 5 * 60_000);
    let ran = false;
    expect(() => store.withLock(() => (ran = true), { timeoutMs: 100 })).toThrow(/could not lock .*held by pid/);
    expect(ran).toBe(false);
    expect(JSON.parse(readFileSync(join(lockDir(), "owner.json"), "utf8")).id).toBe("live");
  });

  it("reclaims a lock whose owner process is gone", () => {
    const dead = spawnSync(process.execPath, ["-e", "process.pid"]).pid!;
    plant({ pid: dead, host: hostname(), id: "dead" });
    expect(store.withLock(() => JSON.parse(readFileSync(join(lockDir(), "owner.json"), "utf8")).pid, { timeoutMs: 1000 })).toBe(process.pid);
    expect(existsSync(lockDir())).toBe(false);
  });

  it("reclaims an ownerless lock only once it is old", () => {
    mkdirSync(lockDir());
    expect(() => store.withLock(() => 1, { timeoutMs: 50 })).toThrow(/could not lock/);
    const t = new Date(Date.now() - 60_000);
    utimesSync(lockDir(), t, t);
    expect(store.withLock(() => 1, { timeoutMs: 1000 })).toBe(1);
  });

  it("releases only its own lock, and lets the holder lock again inside", () => {
    store.withLock(() => {
      // 같은 프로세스 안의 중첩 잠금은 기다리지 않는다
      expect(store.withLock(() => 2, { timeoutMs: 50 })).toBe(2);
      expect(existsSync(lockDir())).toBe(true);
      // 누가 이 잠금을 자기 것으로 바꿔 놓았으면 끝날 때 지우지 않는다
      writeFileSync(join(lockDir(), "owner.json"), JSON.stringify({ pid: process.ppid, host: hostname(), id: "someone-else" }));
    });
    expect(existsSync(lockDir())).toBe(true);
  });
});

describe("claim bookkeeping on failure", () => {
  it("leaves no claim when describing the task fails", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const outputLog = store.outputLog.bind(store);
    store.outputLog = () => {
      throw new Error("disk gone");
    };
    expect(() => claimNext(store)).toThrow(/disk gone/);
    store.outputLog = outputLog;
    const state = deriveState(store.events());
    expect(state.nodes.get("a")!.status).toBe("ready");
    expect(state.nodes.get("b")!.status).toBe("ready");
    expect(store.events().some((e) => e.type === "claim")).toBe(false);
  });
});
