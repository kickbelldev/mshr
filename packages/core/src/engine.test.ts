import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-test-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const plan = (graph: GraphSpec) => store.append({ type: "plan", graph });
const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));
const finishOrder = () => store.events().filter((e) => e.type === "finish").map((e) => (e as { id: string }).id);

describe("runWorker", () => {
  it("runs ready nodes without waiting for unrelated slow nodes", async () => {
    plan({
      version: 1,
      nodes: {
        slow: { run: "sleep 0.6" },
        fast: { run: "echo fast" },
        after: { run: "echo after", needs: ["fast"] },
      },
    });
    await runWorker(store, { pollMs: 20 });
    expect(statuses()).toEqual({ slow: "succeeded", fast: "succeeded", after: "succeeded" });
    expect(finishOrder().indexOf("after")).toBeLessThan(finishOrder().indexOf("slow"));
  });

  it("skips everything on an unchanged re-run", async () => {
    const graph: GraphSpec = { version: 1, nodes: { a: { run: "echo a", inputs: [] }, b: { run: "echo b", needs: ["a"], inputs: [] } } };
    plan(graph);
    await runWorker(store);
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "cached", b: "cached" });
  });

  it("skips downstream when an upstream re-runs with the same output (early cutoff)", async () => {
    writeFileSync(join(root, "in.txt"), "1");
    plan({
      version: 1,
      nodes: {
        check: { run: "test -s in.txt && echo ok", inputs: ["in.txt"] },
        next: { run: "echo next", needs: ["check"], inputs: [] },
      },
    });
    await runWorker(store);
    writeFileSync(join(root, "in.txt"), "2");
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ check: "succeeded", next: "cached" });
  });

  it("re-runs downstream when upstream output changes", async () => {
    writeFileSync(join(root, "in.txt"), "1");
    plan({
      version: 1,
      nodes: {
        cat: { run: "cat in.txt", inputs: ["in.txt"] },
        next: { run: "echo next", needs: ["cat"] },
      },
    });
    await runWorker(store);
    writeFileSync(join(root, "in.txt"), "2");
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ cat: "succeeded", next: "succeeded" });
  });

  it("always runs run nodes that declare no inputs", async () => {
    plan({ version: 1, nodes: { a: { run: "echo a" } } });
    await runWorker(store);
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "succeeded" });
  });

  it("blocks downstream of a failure and keeps independent work going", async () => {
    plan({
      version: 1,
      nodes: {
        bad: { run: "echo boom >&2; exit 3" },
        child: { run: "echo child", needs: ["bad"] },
        grandchild: { run: "echo gc", needs: ["child"] },
        other: { run: "echo other" },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ bad: "failed", child: "blocked", grandchild: "blocked", other: "succeeded" });
    const bad = deriveState(store.events()).nodes.get("bad")!;
    expect(bad.exitCode).toBe(3);
    expect(bad.summary).toContain("boom");
  });

  it("enforces timeouts", async () => {
    plan({ version: 1, nodes: { hang: { run: "sleep 5", timeout: 0.2 } } });
    await runWorker(store, { pollMs: 20 });
    const ns = deriveState(store.events()).nodes.get("hang")!;
    expect(ns.status).toBe("failed");
    expect(ns.exitCode).toBe(124);
  });

  it("hands agent nodes to the agent and continues after done", async () => {
    plan({
      version: 1,
      nodes: {
        test: { run: "echo 3 passed", inputs: [] },
        review: { agent: "summarize", needs: ["test"] },
        publish: { run: "echo publish", needs: ["review"], inputs: [] },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ test: "succeeded", review: "ready", publish: "pending" });

    const task = claimNext(store);
    expect(task?.id).toBe("review");
    expect(task?.upstream[0]?.summary).toContain("3 passed");
    expect(claimNext(store)).toBeNull();

    completeAgent(store, "review", { claim: task!.claim!, summary: "all good" });
    await runWorker(store);
    expect(statuses()).toEqual({ test: "succeeded", review: "succeeded", publish: "succeeded" });

    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ test: "cached", review: "cached", publish: "cached" });
  });
});

describe("re-evaluation during a run", () => {
  it("re-runs a node that was running when a reset arrived", async () => {
    writeFileSync(join(root, "v.txt"), "1");
    plan({ version: 1, nodes: { slow: { run: "sleep 0.3; cat v.txt", inputs: ["v.txt"] } } });
    const worker = runWorker(store, { pollMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    writeFileSync(join(root, "v.txt"), "2");
    store.append({ type: "reset" });
    await worker;
    const ns = deriveState(store.events()).nodes.get("slow")!;
    expect(ns.status).toBe("succeeded");
    expect(ns.summary).toContain("2");
    expect(store.events().filter((e) => e.type === "start")).toHaveLength(2);
  });
});
