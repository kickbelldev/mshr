import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { budgetUse } from "./budget.js";
import { runWorker } from "./engine.js";
import { patchGraph } from "./patch.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-budget-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// 비용 $0.4를 알려 주는 가짜 헤드리스 러너.
const RUNNER = `echo '{"result":"done","total_cost_usd":0.4,"is_error":false}'`;
const graph = (budget: GraphSpec["budget"]): GraphSpec => ({
  version: 1,
  runner: "fake",
  runners: { fake: { command: RUNNER, max: 1 } },
  budget,
  nodes: {
    a: { agent: "a" },
    b: { agent: "b", needs: ["a"] },
    c: { agent: "c", needs: ["b"] },
    lint: { run: "echo lint" },
  },
});
const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));

describe("budget", () => {
  it("holds new agent runs once the cost cap is reached, and resumes when raised", async () => {
    store.append({ type: "plan", graph: graph({ usd: 0.7 }) });
    await runWorker(store);
    // a ($0.4), b ($0.8 >= 0.7) ran; c waits. run nodes are not held.
    expect(statuses()).toEqual({ a: "succeeded", b: "succeeded", c: "pending", lint: "succeeded" });
    expect(budgetUse(store.events())).toEqual({ usd: 0.8, runs: 2 });
    expect(store.events().filter((e) => e.type === "budget")).toHaveLength(1);

    patchGraph(store, [{ op: "budget", budget: { usd: 2 } }]);
    await runWorker(store);
    expect(statuses().c).toBe("succeeded");
  });

  it("caps the number of agent runs", async () => {
    store.append({ type: "plan", graph: graph({ agentRuns: 1 }) });
    await runWorker(store);
    expect(statuses()).toMatchObject({ a: "succeeded", b: "pending" });
  });

  it("does not count cached agent nodes", async () => {
    store.append({ type: "plan", graph: graph({ agentRuns: 3 }) });
    await runWorker(store);
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toMatchObject({ a: "cached", b: "cached", c: "cached" });
    expect(budgetUse(store.events()).runs).toBe(3);
  });
});
