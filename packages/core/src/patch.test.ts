import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker } from "./engine.js";
import { applyPatch, patchGraph, PatchError } from "./patch.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

const base: GraphSpec = {
  version: 1,
  nodes: {
    a: { run: "echo a" },
    b: { run: "echo b", needs: ["a"] },
    c: { run: "echo c", needs: ["b"] },
    d: { run: "echo d" },
  },
};

describe("applyPatch", () => {
  it("resets changed nodes and their descendants only", () => {
    const r = applyPatch(base, [{ op: "replace", id: "b", node: { run: "echo B", needs: ["a"] } }]);
    expect(r.reset.sort()).toEqual(["b", "c"]);
    expect(base.nodes.b!.run).toBe("echo b");
  });

  it("applies several ops atomically", () => {
    const r = applyPatch(base, [
      { op: "add", id: "fix", node: { agent: "fix it", needs: ["a"] } },
      { op: "rewire", id: "c", needs: ["fix"] },
      { op: "remove", id: "b" },
    ]);
    expect(Object.keys(r.graph.nodes).sort()).toEqual(["a", "c", "d", "fix"]);
    expect(r.removed).toEqual(["b"]);
  });

  it("rejects a patch that leaves a dangling dependency", () => {
    expect(() => applyPatch(base, [{ op: "remove", id: "a" }])).toThrow(PatchError);
  });

  it("rejects cycles", () => {
    expect(() => applyPatch(base, [{ op: "rewire", id: "a", needs: ["c"] }])).toThrow(/cycle/);
  });

  it("rejects duplicate adds and unknown ids", () => {
    expect(() => applyPatch(base, [{ op: "add", id: "a", node: { run: "x" } }])).toThrow(/already exists/);
    expect(() => applyPatch(base, [{ op: "rerun", id: "zz" }])).toThrow(/no such node/);
  });
});

describe("patchGraph", () => {
  let root: string;
  let store: Store;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mshr-patch-"));
    store = Store.init(root);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));

  it.each(["assign", "team"])("schedules a ready host task after a %s edit selects a runner", async (kind) => {
    store.append({ type: "plan", graph: {
      version: 1, teams: { qa: kind === "team" ? {} : { runner: "fake" } }, runners: { fake: "echo reviewed; echo DONE" },
      nodes: { a: { agent: "review", team: kind === "team" ? "qa" : undefined }, keep: { run: "echo keep" } },
    } });
    await runWorker(store);
    expect(statuses().a).toBe("ready");
    const result = patchGraph(store, [kind === "team"
      ? { op: "team", name: "qa", team: { runner: "fake" } }
      : { op: "assign", id: "a", team: "qa" }]);
    expect(result.reset).toEqual(["a"]);
    await runWorker(store);
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "succeeded", summary: "reviewed" });
  });

  it("fixes a failed node and resumes without touching unrelated nodes", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        nodes: { build: { run: "exit 1" }, test: { run: "echo t", needs: ["build"] }, docs: { run: "echo docs" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ build: "failed", test: "blocked", docs: "succeeded" });

    patchGraph(store, [{ op: "replace", id: "build", node: { run: "echo built" } }]);
    expect(statuses()).toEqual({ build: "pending", test: "pending", docs: "succeeded" });
    await runWorker(store);
    expect(statuses()).toEqual({ build: "succeeded", test: "succeeded", docs: "succeeded" });
  });

  it("fingerprint: exit ignores output differences downstream", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        nodes: {
          t: { run: "date +%N", fingerprint: "exit", inputs: [] },
          after: { run: "echo after", needs: ["t"], inputs: [] },
        },
      },
    });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "t" }]);
    await runWorker(store);
    expect(statuses()).toEqual({ t: "succeeded", after: "cached" });
  });

  it("a patch that touches a running node re-runs it after it finishes", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "sleep 0.3; echo old" } } } });
    const worker = runWorker(store, { pollMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    patchGraph(store, [{ op: "replace", id: "a", node: { run: "echo new" } }]);
    await worker;
    expect(deriveState(store.events()).nodes.get("a")?.summary).toContain("new");
  });

  it("rerun bypasses the cache for that node", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "echo a", inputs: [] } } } });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "a" }]);
    await runWorker(store);
    expect(statuses()).toEqual({ a: "succeeded" });
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "cached" });
  });
});
