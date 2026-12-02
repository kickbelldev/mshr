import { completeAgent, failAgent } from "./agent.js";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { acquireWorker, beginRun, installPlan, releaseWorker, workerPid } from "./lifecycle.js";
import { Store } from "./store.js";
import { workerMain } from "./worker.js";

let store: Store;
const graph = { version: 1 as const, nodes: { a: { run: "echo a" } } };
beforeEach(() => { store = Store.init(mkdtempSync(join(tmpdir(), "mshr-lifecycle-"))); });
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

it("does not allow a delayed worker to execute a replacement plan", async () => {
  installPlan(store, graph, "a.yaml");
  const run = beginRun(store)!;
  expect(installPlan(store, graph, "b.yaml")).toEqual({ kind: "conflict", source: "a.yaml" });
  installPlan(store, graph, "b.yaml", true);
  await workerMain(store, {}, run.plan);
  expect(store.events().map(e => e.type)).toEqual(["plan", "reset", "plan"]);
});

it("excludes other workers and plan replacement until the owner leaves", () => {
  installPlan(store, graph, "a.yaml");
  const { plan } = beginRun(store)!;
  writeFileSync(join(store.dir, "worker.pid"), "");
  expect(acquireWorker(store, plan)).toBe(true);
  expect(acquireWorker(store, plan)).toBe(false);
  expect(workerPid(store)).toBe(process.pid);
  expect(installPlan(store, graph, "a.yaml", true)).toEqual({ kind: "running" });
  releaseWorker(store);
  expect(workerPid(store)).toBeNull();
  expect(installPlan(store, graph, "a.yaml").kind).toBe("planned");
});

it("preserves valid records on either side of a torn write, even across init", () => {
  installPlan(store, graph, "a.yaml");
  appendFileSync(store.eventsPath, '{"ty');
  Store.init(store.root).append({ type: "reset" });
  appendFileSync(store.eventsPath, JSON.stringify({ type: "budget", ts: new Date().toISOString() }));
  store.append({ type: "reset" });
  expect(store.events().map(e => e.type)).toEqual(["plan", "reset", "budget", "reset"]);
});

it("recomputes a truncated cache entry", () => {
  writeFileSync(join(store.dir, "cache", "k.json"), "{");
  expect(store.cacheGet("k")).toBeNull();
  const entry = { summary: "done", outputHash: "hash" };
  store.cachePut("k", entry);
  expect(store.cacheGet("k")).toEqual(entry);
});

it("rejects a delayed takeover even if a replacement plan reuses the node id", () => {
  const review = { version: 1 as const, nodes: { a: { agent: "review" } } };
  installPlan(store, review, "a.yaml");
  const { plan } = beginRun(store)!;
  installPlan(store, review, "a.yaml");
  store.append({ type: "ready", id: "a", key: "new" });
  expect(() => completeAgent(store, "a", { takeover: true, plan })).toThrow("plan was replaced");
  expect(() => failAgent(store, "a", { takeover: true, plan })).toThrow("plan was replaced");
  expect(store.events().at(-1)?.type).toBe("ready");
});
