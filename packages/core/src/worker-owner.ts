import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { pidAlive, type LockOwner } from "./dir-lock.js";

/** 나중에 그 PID가 같은 프로세스인지 대조할 기록. 시작 시각을 조회할 권한이 없으면 started를 비운다. */
export interface ProcessMark {
  /** OS가 기록한 시작 시각. */
  started?: string;
  /** 이 시각에 그 PID는 기록한 프로세스였다. */
  at?: string;
}

export interface WorkerOwner extends LockOwner, ProcessMark {}

// PID와 별도로 OS가 기록한 시작 시각을 비교한다. 조회 실패를 소유자의 죽음으로 해석하지 않는다.
export function processStart(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("invalid worker PID");
  if (process.platform === "win32") {
    const ticks = execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
    ], { encoding: "utf8", windowsHide: true }).trim();
    if (!/^\d+$/.test(ticks)) throw new Error(`cannot identify worker ${pid}`);
    return ticks;
  }
  if (process.platform === "linux") {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (!ticks) throw new Error(`cannot identify worker ${pid}`);
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() + "/" + ticks;
  }
  const start = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  }).trim();
  if (!start) throw new Error(`cannot identify worker ${pid}`);
  return start;
}

/**
 * 시작 시각을 조회할 권한이 없으면 undefined. macOS sandbox(Codex, Antigravity)는 setuid 프로그램인 /bin/ps를 띄우지 못하게 막는다.
 * 다른 실패는 그대로 던진다.
 */
export function readableStart(pid: number): string | undefined {
  try {
    return processStart(pid);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "EPERM" || code === "EACCES") return undefined;
    throw err;
  }
}

/** 살아 있는 pid가 기록한 그 프로세스인가. unknown: 시작 시각을 조회할 권한이 없어 대조할 수 없다. */
export function matchProcess(pid: number, mark: ProcessMark): "same" | "other" | "unknown" {
  const started = readableStart(pid);
  if (started === undefined) return "unknown";
  if (mark.started !== undefined) return started === mark.started ? "same" : "other";
  // started를 비우는 곳은 macOS뿐이고, 그 시작 시각은 초 단위로 내린 UTC다. at보다 늦게 시작했으면 PID가 재사용됐다.
  const began = Date.parse(`${started} UTC`);
  const at = Date.parse(mark.at ?? "");
  if (Number.isNaN(began) || Number.isNaN(at)) return "unknown";
  return began <= at ? "same" : "other";
}

export function newWorkerOwner(): WorkerOwner {
  const owner = { pid: process.pid, host: hostname(), id: randomUUID() };
  const started = readableStart(process.pid);
  // 구버전은 started가 없는 기록을 손상으로 보고 워커를 새로 띄우지 않는다. 모르는 값을 적으면 죽은 워커로 보고 하나 더 띄운다.
  return started === undefined ? { ...owner, at: new Date().toISOString() } : { ...owner, started };
}

export function localWorker(owner: WorkerOwner | number | null): number | null {
  if (owner === null) return null;
  // 구버전의 숫자 파일에는 시작 시각이 없다. 살아 있는 프로세스는 보수적으로 보호한다.
  if (typeof owner === "number") return owner > 0 && pidAlive(owner) ? owner : null;
  if (!pidAlive(owner.pid)) return null;
  try {
    // 대조할 수 없으면(unknown) 살아 있는 프로세스를 보호한다.
    return matchProcess(owner.pid, owner) === "other" ? null : owner.pid;
  } catch (err) {
    if (!pidAlive(owner.pid)) return null;
    throw err;
  }
}
