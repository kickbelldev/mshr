import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pidAlive as alive } from "./dir-lock.js";
import { applyEdits } from "./graph-edits.js";
import { acquireWorker, beginRun, installPlan, workerPid } from "./lifecycle.js";
import { mapSnapshot } from "./map.js";
import { resumeGraph } from "./resume.js";
import { startProcess } from "./run-process.js";
import { deriveState, hasCurrentLog } from "./state.js";
import { stopRun } from "./stop.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { pollWait } from "./wait.js";
import { workerMain } from "./worker.js";

let store: Store;
beforeEach(() => { store = Store.init(mkdtempSync(join(tmpdir(), "mshr-stop-"))); });
afterEach(async () => {
  await stopRun(store);
  rmSync(store.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const start = (nodes: GraphSpec["nodes"]) => {
  installPlan(store, { version: 1, nodes }, "a.yaml");
  return workerMain(store, { pollMs: 20 }, beginRun(store)!.planId);
};
const status = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));
const read = (name: string) => (existsSync(join(store.root, name)) ? readFileSync(join(store.root, name), "utf8").trim() : "");
const until = async (cond: () => boolean) => {
  for (const end = Date.now() + 5000; !cond(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
};
/** 자식 프로세스까지 있는 오래 도는 명령. PID들을 <name>.pids에 적는다. */
const long = (name: string) => `echo working; sleep 60 & echo "$$ $!" >> ${name}.pids; wait`;
const pids = (name: string) => read(`${name}.pids`).split(/\s+/).filter(Boolean).map(Number);
const records = () => (existsSync(join(store.dir, "processes")) ? readdirSync(join(store.dir, "processes")) : []);

it("stops the whole graph, keeps it on hold through edits, and continues with the next run", async () => {
  const worker = start({ a: { run: long("a") }, b: { run: "echo b >> b.txt", needs: ["a"] } });
  await until(() => pids("a").length === 2);
  const result = await stopRun(store);
  expect(result).toEqual({ stopped: ["a"], paused: true, left: [] });
  await worker;
  expect(pids("a").some(alive)).toBe(false);
  expect(records()).toEqual([]);
  expect(workerPid(store)).toBeNull();
  expect(status()).toEqual({ a: "pending", b: "pending" });
  expect(pollWait(store, 0, 0)?.reason).toBe("stopped");
  expect(resumeGraph(store)).toMatchObject({ stopped: true, next: [{ reason: "continue the stopped run" }] });
  expect(mapSnapshot(store.events())!.map.nodes[0]!.segments).toMatchObject([{ kind: "run", status: "stopped" }]);

  // 편집은 멈춘 그래프를 다시 돌리지 않고, 늦게 뜬 워커도 시작하지 못한다.
  expect(applyEdits(store, [{ op: "replace", id: "a", node: { run: "echo a >> a.txt" } }]).resume).toBeUndefined();
  expect(acquireWorker(store, deriveState(store.events()).planId!)).toBeNull();
  await workerMain(store, {}, beginRun(store)!.planId);
  expect(status()).toEqual({ a: "succeeded", b: "succeeded" });
});

it("refuses to start a worker that was launched just before the stop", async () => {
  installPlan(store, { version: 1, nodes: { a: { run: "echo a >> a.txt" } } }, "a.yaml");
  const { planId } = beginRun(store)!;
  expect(await stopRun(store)).toMatchObject({ stopped: [], paused: true });
  await workerMain(store, {}, planId);
  expect(read("a.txt")).toBe("");
});

it("stops one node without retrying it while the others keep running", async () => {
  const worker = start({
    a: { run: long("a"), retries: 3 },
    b: { run: "while [ ! -f go ]; do sleep 0.05; done" },
    after: { run: "true", needs: ["a"] },
  });
  await until(() => pids("a").length === 2 && status().b === "running");
  expect(await stopRun(store, ["a"])).toEqual({ stopped: ["a"], paused: false, left: [] });
  expect(pids("a").some(alive)).toBe(false);
  expect(status()).toEqual({ a: "failed", b: "running", after: "blocked" });
  expect(hasCurrentLog(deriveState(store.events()).nodes.get("a")!)).toBe(true);
  expect(readFileSync(store.logPath("a"), "utf8")).toContain("working");
  expect(pollWait(store, 0, 0)?.reason).toBe("failed");
  writeFileSync(join(store.root, "go"), "");
  await worker;
  expect(status()).toEqual({ a: "failed", b: "succeeded", after: "blocked" });
  expect(pids("a")).toHaveLength(2);
});

it("remembers that the user stopped a node in the app", async () => {
  const worker = start({ a: { run: long("a") }, b: { run: "echo b" } });
  await until(() => pids("a").length === 2 && status().b === "succeeded");
  await expect(stopRun(store, ["b"], "user")).rejects.toThrow("b is not running (succeeded)");
  expect(await stopRun(store, ["a"], "user")).toEqual({ stopped: ["a"], paused: false, left: [] });
  expect(pids("a").some(alive)).toBe(false);
  await worker;
  expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "failed", stoppedBy: "user" });
  expect(mapSnapshot(store.events())!.map.nodes[0]).toMatchObject({ stopped: "user", summary: "stopped by the user" });
});

it("refuses to stop nodes msh is not running, and stops nothing", async () => {
  const worker = start({ a: { run: long("a") }, b: { run: "true", needs: ["a"] }, c: { agent: "review" } });
  await until(() => pids("a").length === 2 && status().c === "ready");
  store.append({ type: "claim", id: "c", token: "t" });
  await expect(stopRun(store, ["a", "nope"])).rejects.toThrow("unknown node: nope");
  await expect(stopRun(store, ["a", "b"])).rejects.toThrow("b is not running (pending)");
  await expect(stopRun(store, ["a", "c"])).rejects.toThrow("msh release c");
  expect(status().a).toBe("running");
  await stopRun(store);
  await worker;
  expect(status().c).toBe("claimed");
});

it("ends the process of a removed node, also when the same id is added back", async () => {
  const worker = start({ a: { run: long("a") } });
  await until(() => pids("a").length === 2);
  applyEdits(store, [{ op: "remove", id: "a" }]);
  applyEdits(store, [{ op: "add", id: "a", node: { run: "echo again >> a.txt" } }]);
  await worker;
  expect(pids("a").some(alive)).toBe(false);
  expect(read("a.txt")).toBe("again");
  expect(status()).toEqual({ a: "succeeded" });
});

it("kills a command that ignores SIGTERM", async () => {
  const worker = start({ a: { run: `trap '' TERM; echo $$ > a.pids; while :; do sleep 0.1; done` } });
  await until(() => pids("a").length === 1);
  await stopRun(store);
  await worker;
  expect(pids("a").some(alive)).toBe(false);
});

/** 워커가 죽고 남은 상태를 만든다: start와 프로세스 기록은 있고 워커는 없다. */
const orphan = async (node: string, command: string) => {
  store.append({ type: "start", id: node, key: "k" });
  const { child } = startProcess(store, node, "k", command, { cwd: store.root, stdio: ["ignore", "ignore", "ignore"] });
  return child.pid!;
};

it("ends what a dead worker left before running the node again", async () => {
  installPlan(store, { version: 1, nodes: { a: { run: `case "$(ps -o stat= -p $(cat old))" in ""|Z*) echo ran >> a.txt;; esac` } } }, "a.yaml");
  beginRun(store);
  await orphan("a", "sleep 60 & echo $! > old; wait");
  await until(() => read("old") !== "");
  const old = Number(read("old"));
  await workerMain(store, {}, beginRun(store)!.planId);
  expect(alive(old)).toBe(false);
  expect(read("a.txt")).toBe("ran");
  expect(records()).toEqual([]);
});

it("does not start a command it could not record", async () => {
  symlinkSync(join(store.root, "nowhere", "processes"), join(store.dir, "processes")); // 읽으면 비어 있고 쓰면 실패한다
  await start({ a: { run: "echo ran >> a.txt" } });
  expect(status()).toEqual({ a: "failed" });
  expect(deriveState(store.events()).nodes.get("a")!.summary).toContain("spawn error: ");
  await new Promise((r) => setTimeout(r, 200));
  expect(read("a.txt")).toBe("");
});

it("ends a leftover group whose leader already exited, without a worker", async () => {
  installPlan(store, { version: 1, nodes: { a: { run: "true" } } }, "a.yaml");
  beginRun(store);
  const leader = await orphan("a", "sleep 60 & echo $! > old; sleep 0.3");
  await until(() => read("old") !== "" && !alive(leader));
  expect(alive(Number(read("old")))).toBe(true);
  expect(await stopRun(store)).toMatchObject({ stopped: ["a"], left: [] });
  expect(alive(Number(read("old")))).toBe(false);
});

it("does not touch a process that reused a recorded pid", async () => {
  installPlan(store, { version: 1, nodes: { a: { run: "true" } } }, "a.yaml");
  beginRun(store);
  const pid = await orphan("a", "sleep 60");
  const file = join(store.dir, "processes", records()[0]!);
  const record = readFileSync(file, "utf8");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(record), started: "an earlier process" }));
  await stopRun(store);
  expect(alive(pid)).toBe(true);
  expect(records()).toEqual([]);
  process.kill(-pid, "SIGKILL");
});

it("stops the graph when the worker is told to exit", async () => {
  const worker = start({ a: { run: long("a") } });
  await until(() => pids("a").length === 2);
  process.kill(process.pid, "SIGTERM");
  expect(await worker).toBe("SIGTERM");
  expect(pids("a").some(alive)).toBe(false);
  expect(deriveState(store.events()).stopped).toBe(true);
  expect(process.listenerCount("SIGTERM")).toBe(process.listenerCount("SIGHUP"));
});
