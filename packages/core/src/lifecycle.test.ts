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
  await workerMain(store, {}, run.planId);
  expect(store.events().map(e => e.type)).toEqual(["plan", "reset", "plan"]);
});

it("excludes other workers and plan replacement until the owner leaves", () => {
  installPlan(store, graph, "a.yaml");
  const { planId } = beginRun(store)!;
  const owner = acquireWorker(store, planId)!;
  expect(owner.pid).toBe(process.pid);
  expect(acquireWorker(store, planId)).toBeNull();
  expect(workerPid(store)).toBe(process.pid);
  expect(installPlan(store, graph, "a.yaml", true)).toEqual({ kind: "running" });
  releaseWorker(store, owner);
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
  expect(store.cacheGet("k")).toMatchObject(entry);
});

it("rejects a delayed takeover even if a replacement plan reuses the node id", () => {
  const review = { version: 1 as const, nodes: { a: { agent: "review" } } };
  installPlan(store, review, "a.yaml");
  const { planId } = beginRun(store)!;
  installPlan(store, review, "a.yaml");
  store.append({ type: "ready", id: "a", key: "new" });
  expect(() => completeAgent(store, "a", { takeover: true, planId })).toThrow("plan was replaced");
  expect(() => failAgent(store, "a", { takeover: true, planId })).toThrow("plan was replaced");
  expect(store.events().at(-1)?.type).toBe("ready");
});

it("does not reuse a plan ID when a project is initialized again", async () => {
  installPlan(store, graph, "a.yaml");
  const old = beginRun(store)!;
  rmSync(store.dir, { recursive: true });
  store = Store.init(store.root);
  installPlan(store, graph, "a.yaml");
  await workerMain(store, {}, old.planId);
  expect(store.events()).toHaveLength(1);
  expect(beginRun(store)!.planId).not.toBe(old.planId);
});

it("recovers an orphan on PID reuse and refuses release by an old owner", () => {
  installPlan(store, graph, "a.yaml");
  const { planId } = beginRun(store)!;
  const old = acquireWorker(store, planId)!;
  store.append({ type: "start", id: "a", key: "k" });
  writeFileSync(join(store.dir, "worker.pid"), JSON.stringify({ ...old, started: "previous process" }));
  expect(workerPid(store)).toBeNull();
  const next = acquireWorker(store, planId)!;
  expect(store.events().at(-1)).toMatchObject({ type: "requeue", ids: ["a"] });
  releaseWorker(store, old);
  expect(workerPid(store)).toBe(process.pid);
  releaseWorker(store, next);
});

it("protects renamed live workers and allows explicit recovery of foreign records", () => {
  installPlan(store, graph, "a.yaml");
  const { planId } = beginRun(store)!;
  const owner = acquireWorker(store, planId)!;
  const path = join(store.dir, "worker.pid");
  const foreign = { ...owner, host: owner.host + "-old" };
  writeFileSync(path, JSON.stringify(foreign));
  expect(workerPid(store)).toBe(owner.pid);
  expect(() => store.unlock()).toThrow("still running");
  writeFileSync(path, JSON.stringify({ ...foreign, started: "previous process" }));
  expect(installPlan(store, graph, "a.yaml")).toMatchObject({ kind: "foreign" });
  expect(acquireWorker(store, planId)).toBeNull();
  expect(store.unlock()).toContain(foreign.host);
  expect(workerPid(store)).toBeNull();
  expect(installPlan(store, graph, "a.yaml").kind).toBe("planned");
});

it("requires explicit recovery for damaged records and protects readable live PIDs", () => {
  installPlan(store, graph, "a.yaml");
  const path = join(store.dir, "worker.pid");
  for (const bad of ["", "{", "null", "[]", '{"pid":-1}']) {
    writeFileSync(path, bad);
    expect(() => beginRun(store)).toThrow("unlock --corrupt-worker");
    expect(() => store.unlock()).toThrow("unlock --corrupt-worker");
    expect(store.unlock(true)).toBe("corrupt worker.pid");
  }
  writeFileSync(path, JSON.stringify({ pid: process.pid }));
  expect(() => store.unlock(true)).toThrow("still running");
  writeFileSync(path, `{"pid":${process.pid},"host":`);
  expect(() => store.unlock(true)).toThrow("still running");
  writeFileSync(path, "\uFEFF" + process.pid);
  expect(() => store.unlock(true)).toThrow("not corrupt");
  expect(workerPid(store)).toBe(process.pid);
});
