import { claimNext, completeAgent } from "./agent.js";
import type { PatchOp } from "./types.js";
import { runWorker } from "./engine.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addQuestion, applyEdits, previewEdits, questionState, updateBudget } from "./graph-edits.js";
import { beginRun, installPlan } from "./lifecycle.js";
import { readCursor } from "./cursor.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import { pollWait, touchedSince } from "./wait.js";

let store: Store;
const graph = { version: 1 as const, nodes: { a: { agent: "review" } } };
beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-edits-")));
  installPlan(store, graph, "plan.yaml");
});
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

it("returns the released session and resumes only a started plan, including the first plan", () => {
  const ops = [{ op: "rerun" as const, id: "a" }];
  expect(applyEdits(store, ops).resume).toBeUndefined();
  const { planId } = beginRun(store)!;
  store.append({ type: "ready", id: "a", key: "k" });
  store.append({ type: "claim", id: "a", token: "secret", by: "alice", session: "s1" });
  expect(applyEdits(store, ops)).toMatchObject({ source: "plan.yaml", resume: planId, released: [{ id: "a", by: "alice", session: "s1" }] });
  expect(updateBudget(store, { usd: 5 })).toBe(planId);
  beginRun(store);
  expect(updateBudget(store, { agentRuns: 2 })).toBe(planId);
  expect(deriveState(store.events()).graph?.budget).toEqual({ usd: 5, agentRuns: 2 });
});

it("never returns a different question's answer when an ID is reused", () => {
  const first = addQuestion(store, "dev", "first")!;
  applyEdits(store, [{ op: "remove", id: first.id }]);
  const next = addQuestion(store, "dev", "second")!;
  expect(next.id).toBe(first.id);
  expect(questionState(store, first).kind).toBe("removed");
  expect(questionState(store, next).kind).toBe("current");
  installPlan(store, graph, "plan.yaml");
  expect(questionState(store, next).kind).toBe("replanned");
});

it("prioritizes a ready agent over timeout and records the delivered cursor", () => {
  beginRun(store);
  store.append({ type: "ready", id: "a", key: "k" });
  expect(pollWait(store, readCursor(store), 0)?.reason).toBe("agent");
  expect(readCursor(store)).toBe(store.events().length);
});

it("returns cached answers and limits file warnings to the active plan", () => {
  const q = addQuestion(store, "dev", "question")!;
  store.append({ type: "finish", id: q.id, status: "cached", summary: "answer" });
  expect(questionState(store, q)).toMatchObject({ answered: true, summary: "answer" });
  store.append({ type: "touched", node: q.id, team: "dev", files: ["a"], outside: [{ file: "a", owner: "ops" }] });
  installPlan(store, graph, "plan.yaml");
  expect(touchedSince(store.events())).toEqual([]);
});

it("replaces the question identity even when a patch copies the old spec", () => {
  const q = addQuestion(store, "dev", "first")!;
  const node = deriveState(store.events()).graph!.nodes[q.id]!;
  applyEdits(store, [{ op: "replace", id: q.id, node: { ...node, agent: "second" } }]);
  expect(questionState(store, q).kind).toBe("removed");
});

it("asks a fresh question even when both the id and wording are reused", async () => {
  const q = addQuestion(store, "qa", "Status?")!;
  await runWorker(store);
  completeAgent(store, q.id, { claim: claimNext(store, { only: q.id })!.claim!, summary: "blocked" });
  applyEdits(store, [{ op: "remove", id: q.id }]);
  const second = addQuestion(store, "qa", "Status?")!;
  expect(second.id).toBe(q.id);
  await runWorker(store);
  expect(questionState(store, second)).toMatchObject({ status: "ready", answered: false });
});

it("previews downstream resets, runner changes, removals and released claims from the same patch as apply", () => {
  installPlan(store, {
    version: 1, teams: { qa: {} }, runners: { bot: "echo DONE" },
    nodes: {
      build: { run: "echo build" }, review: { agent: "review", needs: ["build"] },
      qa: { agent: "verify", team: "qa" }, obsolete: { agent: "cleanup" }, docs: { run: "echo docs" },
    },
  }, "plan.yaml");
  store.append({ type: "start", id: "build", key: "b" });
  for (const id of ["review", "qa", "obsolete"]) {
    store.append({ type: "ready", id, key: id });
    store.append({ type: "claim", id, token: "secret", by: "alice" });
  }
  const ops: PatchOp[] = [
    { op: "rerun", id: "build" }, { op: "team", name: "qa", team: { runner: "bot" } },
    { op: "remove", id: "obsolete" },
  ];
  const events = store.events();
  const preview = previewEdits(events, ops, store.root);
  expect(preview).toMatchObject({
    reset: ["build", "review", "qa"], force: ["build"], removed: ["obsolete"],
    released: ["review", "qa", "obsolete"], unchanged: ["docs"],
  });
  expect(preview.affected.sort()).toEqual(["build", "obsolete", "qa", "review"]);
  expect(store.events()).toEqual(events);
  const applied = applyEdits(store, ops);
  expect(applied.result.reset).toEqual(preview.reset);
  expect(applied.released.map(({ id }) => id)).toEqual(preview.released);
  expect(deriveState(store.events()).nodes.get("build")).toMatchObject({ stale: true, status: "running" });
});

it("previews spec-only assignments and rejects the same invalid graph as apply", () => {
  const assign: PatchOp[] = [{ op: "team", name: "qa", team: {} }, { op: "assign", id: "a", team: "qa" }];
  expect(previewEdits(store.events(), assign, store.root)).toMatchObject({ affected: ["a"], reset: [], unchanged: [] });
  const invalid: PatchOp[] = [{ op: "rewire", id: "a", needs: ["a"] }];
  expect(() => previewEdits(store.events(), invalid, store.root)).toThrow(/cycle/);
  expect(() => applyEdits(store, invalid)).toThrow(/cycle/);
});
