import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeAgent, failAgent } from "./agent.js";
import { transition } from "./assign.js";
import { claimForClient, clientWorking, type ClaimedClientTask } from "./client.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { orgSignals, describeSignal } from "./members.js";
import { takeNextStep } from "./next-step.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-next-step-"));
  store = Store.init(root);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const start = async (nodes: Record<string, NodeSpec>, extra: Partial<GraphSpec> = {}) => {
  store.append({ type: "plan", graph: { version: 1, ...extra, nodes } });
  await runWorker(store);
};
const hand = (limit: number, more: number) => claimForClient(store, "codex", { limit, more });
const done = (t: { id: string; claim: string }, next = true) => completeAgent(store, t.id, { claim: t.claim, summary: t.id, next });
const state = () => deriveState(store.events());
const wait = () => pollWait(store, store.events().length, Date.now())!;
/** 끝내고 다음 작업을 받는다. */
const goOn = (t: { id: string; claim: string }): ClaimedClientTask => {
  done(t);
  const next = takeNextStep(store, t.claim);
  if (next.kind !== "task") throw new Error(`no task: ${next.kind}`);
  return next.task;
};
const agent = (extra: Partial<NodeSpec> = {}): NodeSpec => ({ agent: "work", ...extra });

describe("a worker that goes on with a ready step", () => {
  it("takes as many steps as the lead allowed, each as an assignment of its own", async () => {
    await start({ a: agent(), b: agent(), c: agent(), d: agent() });
    const [a] = hand(1, 2);
    expect(a!.prompt).toContain("--next");
    const b = goOn(a!);
    expect(b.id).toBe("b");
    expect(b.claim).not.toBe(a!.claim);
    expect(b.prompt).toContain("up to 1 more");
    expect(() => done(a!)).toThrow();
    const c = goOn(b);
    expect(c.prompt).not.toContain("--next");
    // 허락한 수를 다 썼으면 --next를 붙여도 더 받지 않는다.
    done(c);
    expect(takeNextStep(store, c.claim)).toEqual({ kind: "none" });
    expect(state().nodes.get("d")!.status).toBe("ready");
    expect(clientWorking(state())).toBe(false);
  });

  it("gives nothing to a worker the lead did not allow, or that did not ask", async () => {
    await start({ a: agent(), b: agent() });
    const [a] = hand(1, 0);
    expect(a!.prompt).not.toContain("--next");
    done(a!);
    expect(takeNextStep(store, a!.claim)).toEqual({ kind: "none" });
    const [b] = hand(1, 3);
    done(b!, false);
    expect(takeNextStep(store, b!.claim)).toEqual({ kind: "none" });
  });

  it("leaves steps that use what it did itself to someone else", async () => {
    await start({ a: agent(), b: agent(), "check-a": { run: "true", needs: ["a"] }, "review-a": agent({ needs: ["check-a"] }) });
    const [a, b] = hand(2, 3);
    done(a!);
    await runWorker(store);
    expect(state().nodes.get("review-a")!.status).toBe("ready");
    expect(takeNextStep(store, a!.claim)).toEqual({ kind: "none" });
    expect(goOn(b!).id).toBe("review-a");
  });

  it("leaves steps for another model, for the team, and for the lead to stop first", async () => {
    await start({ a: agent({ model: "fast" }), deep: agent({ model: "deep" }), team: agent({ team: "t" }), role: agent({ role: "r" }), stray: agent({ model: "fast" }) }, { teams: { t: {} } });
    const [a, , stray] = hand(3, 1);
    expect(stray!.id).toBe("stray");
    applyEdits(store, [{ op: "rerun", id: "stray" }]);
    await runWorker(store);
    expect(state().nodes.get("stray")!.status).toBe("ready");
    done(a!);
    expect(takeNextStep(store, a!.claim)).toEqual({ kind: "none" });
  });

  it("takes its own step first when a check sent it back", async () => {
    await start({ a: agent(), b: agent(), z: agent() });
    const [a] = hand(1, 3);
    const b = goOn(a!);
    applyEdits(store, [{ op: "rerun", id: "a", note: "fix the test" }]);
    applyEdits(store, [{ op: "add", id: "0", node: agent() }]);
    await runWorker(store);
    const again = goOn(b);
    expect(again.id).toBe("a");
    expect(again.prompt).toContain("fix the test");
  });

  it("waits only for commands that lead to a step it may take", async () => {
    const waits = async (nodes: Record<string, NodeSpec>) => {
      store.append({ type: "plan", graph: { version: 1, nodes } });
      store.append({ type: "ready", id: "a", key: "a" });
      const [a] = hand(1, 1);
      done(a!);
      return takeNextStep(store, a!.claim).kind;
    };
    expect(await waits({ a: agent(), build: { run: "x" }, next: agent({ needs: ["build"] }) })).toBe("wait");
    expect(await waits({ a: agent(), build: { run: "x", needs: ["a"] }, next: agent({ needs: ["build"] }) })).toBe("none");
    expect(await waits({ a: agent(), other: agent(), next: agent({ needs: ["other"] }) })).toBe("wait"); // other는 아직 평가 전
    expect(await waits({ a: agent(), ok: { approve: "?" }, next: agent({ needs: ["ok"] }) })).toBe("none");
    expect(await waits({ a: agent(), slow: agent({ runner: "claude" }), next: agent({ needs: ["slow"] }) })).toBe("none");
  });

  it("ends when the graph is stopped or replaced", async () => {
    await start({ a: agent(), b: agent() });
    const [a] = hand(1, 1);
    done(a!);
    store.append({ type: "stop" });
    expect(takeNextStep(store, a!.claim)).toEqual({ kind: "none" });
    await start({ a: agent(), b: agent() });
    const [again] = hand(1, 1);
    done(again!);
    await start({ c: agent() });
    expect(takeNextStep(store, again!.claim)).toEqual({ kind: "none" });
    expect(state().nodes.get("c")!.status).toBe("ready");
  });

  it("does not go on after a failure", async () => {
    await start({ a: agent(), b: agent() });
    const [a] = hand(1, 1);
    failAgent(store, "a", { claim: a!.claim, reason: "no" });
    expect(takeNextStep(store, a!.claim)).toEqual({ kind: "none" });
  });
});

describe("what the lead sees of it", () => {
  it("is not woken for a step a worker is about to take, but is for the rest", async () => {
    await start({ a: agent(), b: agent(), x: agent({ needs: ["a"] }) });
    // 자리가 남은 리드: 둘 다 넘겼는데 b가 되돌아왔다.
    const [a, b] = hand(2, 2);
    transition(store, { type: "revoke", claims: [{ id: "b", claim: b!.claim }], reason: "put back" });
    expect(wait().reason).toBe("agent");
    done(a!);
    expect(clientWorking(state())).toBe(true);
    // b는 a를 끝낸 서브에이전트가 가져간다.
    expect(wait().reason).toBe("timeout");
    const next = takeNextStep(store, a!.claim);
    expect(next.kind === "task" && next.task.id).toBe("b");
    await runWorker(store);
    // x는 a의 결과를 쓰므로 리드의 몫이다.
    expect(wait().reason).toBe("agent");
  });

  it("keeps a slot counted as taken while its worker goes on, and frees it when the worker ends", async () => {
    await start({ a: agent(), b: agent(), c: agent(), d: agent() });
    const [a] = hand(1, 1);
    expect(wait().reason).toBe("timeout");
    const b = goOn(a!);
    expect(wait()).toMatchObject({ reason: "timeout", waitingForSlot: ["c", "d"] });
    done(b);
    expect(wait().reason).toBe("agent");
  });

  it("still offers new steps when the lead had slots left", async () => {
    await start({ a: agent(), b: agent({ needs: ["a2"] }), c: agent({ needs: ["a2"] }), a2: agent() });
    const [a, a2] = hand(5, 1);
    done(a2!, false);
    await runWorker(store);
    expect(goOn(a!).id).toBe("b");
    // c가 남았고, 리드는 자리가 없어서 남긴 적이 없다.
    expect(wait().reason).toBe("agent");
  });

  it("gets the step back when a worker was cut off while looking", async () => {
    await start({ a: agent(), b: agent() });
    const [a] = hand(1, 1);
    done(a!);
    expect(wait().reason).toBe("timeout");
    vi.useFakeTimers({ now: Date.now() + 80_000 });
    expect(wait().reason).toBe("agent");
    expect(clientWorking(state())).toBe(false);
  });

  it("learns which worker has a step it took", async () => {
    await start({ a: agent(), b: agent() });
    const [a] = hand(1, 1);
    goOn(a!);
    const signal = orgSignals(state(), {}, [], Date.now() + 11 * 60_000).find((s) => s.kind === "long-claim")!;
    expect(describeSignal(signal)).toContain("a codex subagent you started for a");
    applyEdits(store, [{ op: "rerun", id: "b" }]);
    expect(state().strayWorkers.get("b")).toMatchObject({ client: "codex", startedAs: "a" });
  });
});
