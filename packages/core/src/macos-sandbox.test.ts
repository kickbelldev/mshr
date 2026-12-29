// macOS sandbox(Codex, Antigravity) 안: setuid인 /bin/ps를 띄우지 못하고 os.uptime()도 실패한다. 어느 OS에서든 같은 조건을 만든다.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pidAlive } from "./dir-lock.js";
import { beginRun, installPlan } from "./lifecycle.js";
import { recordProcess } from "./run-process.js";
import { deriveState } from "./state.js";
import { stopRun } from "./stop.js";
import { Store } from "./store.js";
import { unlockWorker, workerStatus } from "./worker-file.js";
import { localWorker, newWorkerOwner } from "./worker-owner.js";
import { workerMain } from "./worker.js";

vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, execFileSync: vi.fn(real.execFileSync) };
});
vi.mock("node:os", async (original) => {
  const real = await original<typeof import("node:os")>();
  return { ...real, uptime: vi.fn(real.uptime) };
});

const platform = process.platform;
const DEAD_PID = 0x7fffffff;
const fail = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
/** ps가 알려 주는 시작 시각 (초 단위 UTC). */
const lstart = (ms: number) => new Date(ms).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (\S+) GMT$/, "$1 $3 $2 $5 $4\n");
const inside = (code = "EPERM") => {
  vi.mocked(execFileSync).mockImplementation(fail(code));
  vi.mocked(uptime).mockImplementation(fail("ERR_SYSTEM_ERROR"));
};
const outside = (startedAt: number) => {
  vi.mocked(execFileSync).mockReturnValue(lstart(startedAt));
  vi.mocked(uptime).mockReturnValue(3600);
};

let store: Store;
const groups: number[] = [];
const file = () => join(store.dir, "worker.pid");
const records = () => existsSync(join(store.dir, "processes")) ? readdirSync(join(store.dir, "processes")) : [];
/** 워커가 죽고 명령만 남은 상태. */
const orphan = (command: string) => {
  installPlan(store, { version: 1, nodes: { a: { run: "echo ran > a.txt" } } }, "a.yaml");
  beginRun(store);
  store.append({ type: "start", id: "a", key: "k" });
  const child = spawn(command, { shell: true, detached: true, cwd: store.root, stdio: "ignore" });
  groups.push(child.pid!);
  recordProcess(store, "a", "k", child.pid!);
  return child.pid!;
};

beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-sandbox-")));
  Object.defineProperty(process, "platform", { value: "darwin" });
  inside();
});
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  vi.mocked(execFileSync).mockReset();
  vi.mocked(uptime).mockReset();
  for (const pid of groups.splice(0)) try { process.kill(-pid, "SIGKILL"); } catch { /* 이미 끝났다 */ }
  rmSync(store.root, { recursive: true, force: true });
});

it.each(["EPERM", "EACCES"])("runs a graph when ps is blocked (%s)", async (code) => {
  inside(code);
  installPlan(store, { version: 1, nodes: { a: { run: "echo hi" } } }, "a.yaml");
  await workerMain(store, {}, beginRun(store)!.planId);
  expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "succeeded", summary: expect.stringContaining("hi") });
  expect(records()).toEqual([]);
});

it("does not hide other lookup failures", () => {
  inside("ENOENT");
  expect(() => newWorkerOwner()).toThrow("ENOENT");
});

it("leaves out a start time it could not read, so older versions refuse the record instead of starting a second worker", () => {
  expect(newWorkerOwner()).toEqual({ pid: process.pid, host: hostname(), id: expect.any(String), at: expect.any(String) });
});

it("sees its worker as live from inside and outside, and as gone once it is dead or its pid is reused", () => {
  const owner = newWorkerOwner();
  const at = Date.parse(owner.at!);
  writeFileSync(file(), JSON.stringify(owner));
  expect(workerStatus(store)).toEqual({ kind: "live", pid: process.pid });
  expect(localWorker({ ...owner, pid: DEAD_PID })).toBeNull();
  outside(at - 100);
  expect(workerStatus(store)).toEqual({ kind: "live", pid: process.pid });
  expect(() => unlockWorker(store)).toThrow(/still running/);
  outside(at + 5000);
  expect(workerStatus(store)).toEqual({ kind: "free" });
  expect(unlockWorker(store)).toContain(String(process.pid));
});

it("protects a live worker that was started outside", () => {
  expect(localWorker({ pid: process.pid, host: hostname(), id: "x", started: "Tue Dec 29 04:00:00 2026" })).toBe(process.pid);
});

it("reports a leftover command it cannot verify, and ends it from outside", async () => {
  const pid = orphan("sleep 60");
  expect(await stopRun(store)).toMatchObject({ stopped: ["a"], left: [{ node: "a", pid }] });
  expect(pidAlive(pid)).toBe(true);
  outside(Date.now() - 1000);
  expect(await stopRun(store)).toMatchObject({ left: [] });
  expect(pidAlive(pid)).toBe(false);
  expect(records()).toEqual([]);
});

it("does not touch an unrelated process that reused the recorded pid", async () => {
  const pid = orphan("sleep 60");
  outside(Date.now() + 5000);
  expect(await stopRun(store)).toMatchObject({ left: [] });
  expect(pidAlive(pid)).toBe(true);
  expect(records()).toEqual([]);
});

it("does not signal what is left of a group when it cannot read the boot time", async () => {
  const leader = orphan("sleep 60 & echo $! > child");
  const child = () => Number(existsSync(join(store.root, "child")) && readFileSync(join(store.root, "child"), "utf8"));
  await expect.poll(() => child() > 0 && !pidAlive(leader)).toBe(true);
  expect(await stopRun(store)).toMatchObject({ left: [{ node: "a", pid: leader }] });
  expect(pidAlive(child())).toBe(true);
  outside(Date.now());
  expect(await stopRun(store)).toMatchObject({ left: [] });
  await expect.poll(() => pidAlive(child())).toBe(false);
});

it("does not take a local process for one recorded on another host", async () => {
  const pid = orphan("sleep 60");
  const record = join(store.dir, "processes", records()[0]!);
  writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), host: "another-host" }));
  outside(Date.now() - 1000);
  await stopRun(store);
  expect(pidAlive(pid)).toBe(true);
});

it("runs again after a crash whose command has already ended, without the boot time", async () => {
  const pid = orphan("true");
  await expect.poll(() => pidAlive(pid)).toBe(false);
  expect(records()).toHaveLength(1);
  await workerMain(store, {}, beginRun(store)!.planId);
  expect(readFileSync(join(store.root, "a.txt"), "utf8")).toBe("ran\n");
  expect(records()).toEqual([]);
});
