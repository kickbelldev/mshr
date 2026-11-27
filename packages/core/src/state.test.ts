import { describe, expect, it } from "vitest";
import type { Event, TimedEvent } from "./events.js";
import { deriveState } from "./state.js";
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
