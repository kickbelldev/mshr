import { describe, expect, it } from "vitest";
import type { Event, TimedEvent } from "./events.js";
import { deriveState, launchable } from "./state.js";
import { isDepSatisfied, isRequiredFailure } from "./node-state.js";
import type { GraphSpec } from "./types.js";

const graph: GraphSpec = { nodes: { a: { run: "true" }, b: { agent: "do b", needs: ["a"] } } };
const at = (events: Event[]): TimedEvent[] => events.map((e, i) => ({ ...e, ts: new Date(1000 * i).toISOString() }) as TimedEvent);

describe("deriveState", () => {
  it("keeps a pending rerun (force and note) through msh run's reset", () => {
    const s = deriveState(
      at([
        { type: "plan", graph },
        { type: "start", id: "a", key: "k" },
        { type: "finish", id: "a", status: "succeeded", key: "k", summary: "" },
        { type: "requeue", ids: ["b"], notes: { b: "try again" } },
        { type: "reset" },
      ]),
    );
    expect(s.nodes.get("b")).toMatchObject({ status: "pending", force: true, note: "try again" });
  });

  it("keeps a requested host rerun until a new review finishes", () => {
    const ready: Event[] = [
      { type: "plan", graph },
      { type: "requeue", ids: ["b"], notes: { b: "check dependencies" } },
      { type: "ready", id: "b", key: "same" },
    ];
    const claimed: Event[] = [...ready, { type: "claim", id: "b", token: "new" }];
    const released: Event[] = [...claimed, { type: "release", ids: ["b"] }];
    const reset: Event = { type: "reset" };
    const patch: Event = { type: "patch", graph, ops: [], reset: ["b"] };
    // 맡긴 노드는 reset으로 풀리지 않는다 (rerun-claims.test.ts).
    for (const [events, edits] of [[ready, [reset, patch]], [claimed, [patch]], [released, [reset, patch]]] as const) {
      for (const edit of edits) {
        expect(deriveState(at([...events, edit])).nodes.get("b")).toMatchObject({
          status: "pending", force: true, note: "check dependencies",
        });
      }
    }
    const finished: Event[] = [...claimed, { type: "finish", id: "b", claim: "new", status: "succeeded", summary: "reviewed" }];
    expect(deriveState(at(finished)).nodes.get("b")?.force).toBeUndefined();
    expect(deriveState(at([...finished, { type: "reset" }])).nodes.get("b")).toMatchObject({ status: "pending" });
    expect(deriveState(at([...finished, { type: "reset" }])).nodes.get("b")?.force).toBeUndefined();
  });

  it("recovers an interrupted runner with its rerun feedback", () => {
    const state = deriveState(at([
      { type: "plan", graph },
      { type: "requeue", ids: ["a"], notes: { a: "check dependencies" } },
      { type: "start", id: "a", key: "k" },
      { type: "reset" },
      { type: "requeue", ids: ["a"] },
    ]));
    expect(state.nodes.get("a")).toMatchObject({ status: "pending", force: true, note: "check dependencies" });
  });

  it("keeps a pending rerun through a later patch that does not touch the node", () => {
    const g2: GraphSpec = { nodes: { ...graph.nodes, c: { run: "true" } } };
    const s = deriveState(
      at([
        { type: "plan", graph },
        { type: "requeue", ids: ["a"] },
        { type: "patch", ops: [], graph: g2, reset: ["a", "c"] },
      ]),
    );
    expect(s.nodes.get("a")).toMatchObject({ status: "pending", force: true });
  });

  it("tallies attempts and cost across real runs, not cache hits", () => {
    const s = deriveState(
      at([
        { type: "plan", graph },
        { type: "start", id: "a", key: "k" },
        { type: "finish", id: "a", status: "failed", key: "k", summary: "", costUsd: 0.1 },
        { type: "requeue", ids: ["a"] },
        { type: "start", id: "a", key: "k" },
        { type: "finish", id: "a", status: "succeeded", key: "k", summary: "", costUsd: 0.25 },
      ]),
    );
    expect(s.nodes.get("a")).toMatchObject({ status: "succeeded", attempts: 2, totalCostUsd: 0.35 });
  });
});

describe("dependency rules", () => {
  const g: GraphSpec = {
    nodes: {
      ok: { run: "true" },
      skip: { run: "true" },
      opt: { run: "false", optional: true },
      req: { run: "false" },
      run: { run: "sleep 9" },
      down: { run: "true", needs: ["ok", "skip", "opt"] },
      stuck: { run: "true", needs: ["req"] },
    },
  };
  const s = deriveState(at([
    { type: "plan", graph: g },
    { type: "start", id: "ok", key: "k" },
    { type: "finish", id: "ok", status: "succeeded", key: "k", summary: "" },
    { type: "finish", id: "skip", status: "skipped", summary: "" },
    { type: "start", id: "opt", key: "k" },
    { type: "finish", id: "opt", status: "failed", key: "k", summary: "" },
    { type: "start", id: "req", key: "k" },
    { type: "finish", id: "req", status: "failed", key: "k", summary: "" },
    { type: "start", id: "run", key: "k" },
  ]));

  it("treats ok results and a failed optional node as satisfied, like launchable", () => {
    expect(["ok", "skip", "opt", "req", "run", "missing"].filter((d) => isDepSatisfied(g, s.nodes, d))).toEqual(["ok", "skip", "opt"]);
    expect(launchable(s)).toEqual(["down"]);
  });

  it("counts only a failed non-optional node as a required failure", () => {
    expect(Object.keys(g.nodes).filter((id) => isRequiredFailure(g, s.nodes, id))).toEqual(["req"]);
    expect(isRequiredFailure(null, s.nodes, "opt")).toBe(true);
    expect(s.nodes.get("stuck")?.status).toBe("blocked");
  });
});
