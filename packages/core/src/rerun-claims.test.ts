import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claimNext, completeAgent, failAgent } from "./agent.js";
import { transition } from "./assign.js";
import { claimForClient } from "./client.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { beginRun, installPlan } from "./lifecycle.js";
import { buildMapData } from "./map.js";
import { deriveState } from "./state.js";
import { publicNodeState } from "./node-state.js";
import { resumeGraph } from "./resume.js";
import { stopRun } from "./stop.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { pollWait } from "./wait.js";

let store: Store;
beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-rerun-claims-")));
  writeFileSync(join(store.root, "in.txt"), "one");
});
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

const node = (id: string) => deriveState(store.events()).nodes.get(id)!;
const graph: GraphSpec = {
  version: 1,
  nodes: {
    read: { run: "cat in.txt", inputs: ["in.txt"] },
    work: { agent: "do it", needs: ["read"] },
    check: { run: "echo checked", inputs: [], needs: ["work"] },
  },
};

/** 계획하고 돌려서 work를 서브에이전트에게 넘긴다. */
async function handOver(g: GraphSpec = graph): Promise<string> {
  installPlan(store, g, "a.yaml");
  beginRun(store);
  await runWorker(store);
  return claimForClient(store, "claude-code")[0]!.claim!;
}

it("does not hand a held node out again when msh run is called again", async () => {
  const claim = await handOver();
  expect(beginRun(store)!.held).toEqual(["work"]);
  // 위쪽을 다시 평가하기 전에도, 한 뒤에도 배정은 그대로다.
  expect(node("work")).toMatchObject({ status: "claimed", claimToken: claim });
  beginRun(store);
  await runWorker(store);
  expect(claimForClient(store, "claude-code")).toEqual([]);
  expect(claimNext(store)).toBeNull();
  expect(node("work").stale).toBeUndefined();

  completeAgent(store, "work", { claim, summary: "did it" });
  await runWorker(store);
  expect(node("work")).toMatchObject({ status: "succeeded", summary: "did it" });
  expect(node("check").status).toBe("succeeded");
});

it("does not hand a held node out again after msh stop and msh run", async () => {
  const claim = await handOver();
  await stopRun(store, []);
  beginRun(store);
  await runWorker(store);
  expect(claimForClient(store, "claude-code")).toEqual([]);
  expect(node("work")).toMatchObject({ status: "claimed", claimToken: claim });
});

it("keeps a node without dependencies, whoever holds it", () => {
  installPlan(store, { version: 1, nodes: { a: { agent: "A" } } }, "a.yaml");
  store.append({ type: "ready", id: "a", key: "k" });
  const { claim } = claimNext(store)!;
  beginRun(store);
  expect(node("a")).toMatchObject({ status: "claimed", claimToken: claim });
  expect(node("a").stale).toBeUndefined();
});

it("takes the node back once re-evaluation gives its dependencies a different result", async () => {
  const claim = await handOver();
  writeFileSync(join(store.root, "in.txt"), "two");
  beginRun(store);
  expect(node("work").status).toBe("claimed");
  await runWorker(store);
  expect(node("work").status).toBe("ready");
  expect(() => completeAgent(store, "work", { claim })).toThrow("no longer assigned to you");
  // 지도의 구간도 이전 담당의 일이 여기서 끝난 것으로 본다.
  const segments = buildMapData(store.events())!.nodes.find((n) => n.id === "work")!.segments;
  expect(segments.filter((s) => s.end === undefined)).toHaveLength(1);
  expect(segments.at(-1)!.status).toBe("waiting");
});

it("re-checks a result handed in before its dependencies were re-evaluated", async () => {
  let claim = await handOver();
  beginRun(store);
  completeAgent(store, "work", { claim, summary: "did it" });
  expect(node("work").status).toBe("pending");
  await runWorker(store);
  expect(node("work")).toMatchObject({ status: "cached", summary: "did it" });

  // 위쪽 결과가 달라졌으면 옛 결과로 만든 답을 쓰지 않는다.
  writeFileSync(join(store.root, "in.txt"), "two");
  beginRun(store);
  await runWorker(store);
  claim = claimNext(store)!.claim!;
  writeFileSync(join(store.root, "in.txt"), "three");
  beginRun(store);
  completeAgent(store, "work", { claim, summary: "from two" });
  await runWorker(store);
  expect(node("work").status).toBe("ready");
});

it("keeps the unconfirmed state through another run, a takeover and a release", async () => {
  await handOver();
  writeFileSync(join(store.root, "in.txt"), "two");
  beginRun(store);
  const { planId } = beginRun(store)!;
  transition(store, { type: "takeover", id: "work", token: "lead", planId });
  expect(node("work")).toMatchObject({ status: "claimed", stale: true });
  transition(store, { type: "revoke", ids: ["work"], reason: "test" });
  // 위쪽이 아직 확인되지 않았으므로 옛 키로 ready가 되지 않는다.
  expect(node("work").status).toBe("pending");
  await runWorker(store);
  expect(node("work").status).toBe("ready");
});

it("still reports a failure from a confirmed assignment", async () => {
  const claim = await handOver();
  beginRun(store);
  await runWorker(store);
  failAgent(store, "work", { claim, reason: "cannot" });
  expect(node("work")).toMatchObject({ status: "failed", summary: "cannot" });
});

it("keeps a requested rerun and its note on the held node", async () => {
  installPlan(store, graph, "a.yaml");
  beginRun(store);
  await runWorker(store);
  store.append({ type: "requeue", ids: ["work"], notes: { work: "look closer" } });
  await runWorker(store);
  claimForClient(store, "claude-code");
  beginRun(store);
  await runWorker(store);
  expect(node("work")).toMatchObject({ status: "claimed", force: true, note: "look closer" });
  expect(publicNodeState(node("work"))).not.toHaveProperty("claimToken");
});

const strays = () => [...deriveState(store.events()).strayWorkers.keys()];

it("tells the next claim to stop a subagent whose node was rerun, once", async () => {
  await handOver();
  expect(applyEdits(store, [{ op: "rerun", id: "work" }]).released).toEqual([{ id: "work", client: "claude-code" }]);
  // msh run을 다시 불러도 이전 서브에이전트가 멈춘 것은 아니다.
  beginRun(store);
  await runWorker(store);
  expect(strays()).toEqual(["work"]);
  const [task] = claimForClient(store, "codex");
  expect(task!.stopFirst).toContain("claude-code subagent");
  // 새 서브에이전트에게 줄 프롬프트에는 넣지 않는다.
  expect(task!.prompt).not.toContain("claude-code subagent");
  expect(strays()).toEqual([]);
  // 띄우지 못해 되돌리면 이전 서브에이전트를 다시 알린다.
  transition(store, { type: "revoke", claims: [{ id: "work", claim: task!.claim }], reason: "msh release" });
  expect(claimNext(store)!.earlierWorker).toMatchObject({ client: "claude-code" });
});

it("tells the next claim when a changed upstream result or a new plan took the node back", async () => {
  await handOver();
  writeFileSync(join(store.root, "in.txt"), "two");
  beginRun(store);
  expect(strays()).toEqual([]);
  await runWorker(store);
  expect(claimForClient(store, "claude-code")[0]!.stopFirst).toBeDefined();

  installPlan(store, graph, "a.yaml");
  beginRun(store);
  await runWorker(store);
  expect(claimForClient(store, "claude-code")[0]!.stopFirst).toBeDefined();
});

it("does not mention a subagent that reported or whose node was released", async () => {
  completeAgent(store, "work", { claim: await handOver(), summary: "did it" });
  applyEdits(store, [{ op: "rerun", id: "work" }]);
  await runWorker(store);
  const [again] = claimForClient(store, "claude-code");
  expect(again).not.toHaveProperty("stopFirst");
  // 다시 평가하는 중에 낸 결과도 낸 것이다.
  beginRun(store);
  completeAgent(store, "work", { claim: again!.claim, summary: "again" });
  expect(strays()).toEqual([]);

  applyEdits(store, [{ op: "rerun", id: "work" }]);
  await runWorker(store);
  const { claim } = claimForClient(store, "claude-code")[0]!;
  transition(store, { type: "revoke", claims: [{ id: "work", claim }], reason: "msh release" });
  expect(claimForClient(store, "claude-code")[0]).not.toHaveProperty("stopFirst");
});

it("keeps the notice for the next claim when the lead takes the node over", async () => {
  await handOver();
  const planId = deriveState(store.events()).planId!;
  completeAgent(store, "work", { takeover: true, planId, summary: "lead did it" });
  applyEdits(store, [{ op: "rerun", id: "work" }]);
  await runWorker(store);
  expect(claimForClient(store, "claude-code")[0]!.stopFirst).toBeDefined();
});

it("ends a held node the user stopped in the app, and tells the lead to end its subagent and leave it", async () => {
  await handOver({ version: 1, nodes: { ...graph.nodes, other: { agent: "do another" }, extra: { agent: "nice to have", optional: true } } });
  const [claim, extra] = [node("work").claimToken!, node("extra").claimToken!];
  await expect(stopRun(store, ["work"])).rejects.toThrow("msh release work");
  pollWait(store, 0, 0);
  expect(await stopRun(store, ["work"], "user")).toEqual({ stopped: ["work"], paused: false, left: [] });
  expect(node("work")).toMatchObject({ status: "failed", stoppedBy: "user", summary: "stopped by the user" });
  expect([node("check").status, node("other").status]).toEqual(["blocked", "claimed"]);
  expect(buildMapData(store.events())!.nodes.map(({ id, stopped }) => [id, stopped])).toContainEqual(["work", "user"]);
  // 늦게 온 결과는 받지 않는다.
  expect(() => completeAgent(store, "work", { claim, summary: "did it" })).toThrow();
  expect(pollWait(store, 0, 0)).toMatchObject({ reason: "failed" });
  expect(resumeGraph(store)!.next.map(({ reason }) => reason)).toContain("work was stopped by the user, so leave it unless they ask");
  // 막지 않는 작업이라도, 그 서브에이전트는 리드가 끝내야 한다.
  await stopRun(store, ["extra"], "user");
  expect(() => failAgent(store, "extra", { claim: extra, summary: "late" })).toThrow();
  expect(pollWait(store, 0, 0)).toMatchObject({ reason: "failed" });

  // 리드가 이어 가거나 앞의 작업을 다시 돌려도, 멈춘 작업은 그대로다.
  beginRun(store);
  await runWorker(store);
  applyEdits(store, [{ op: "rerun", id: "read" }]);
  await runWorker(store);
  expect([node("read").status, node("work").stoppedBy, node("extra").stoppedBy, node("check").status]).toEqual(["succeeded", "user", "user", "blocked"]);

  applyEdits(store, [{ op: "rerun", id: "work" }]);
  beginRun(store);
  await runWorker(store);
  expect(node("work").stoppedBy).toBeUndefined();
  expect(claimForClient(store, "claude-code")[0]!.stopFirst).toContain("claude-code subagent");
});
