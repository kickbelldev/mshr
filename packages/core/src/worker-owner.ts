import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { pidAlive, type LockOwner } from "./dir-lock.js";

export interface WorkerOwner extends LockOwner {
  started: string;
}

// PID와 별도로 OS가 기록한 시작 시각을 비교한다. 조회 실패를 소유자의 죽음으로 해석하지 않는다.
function processStart(pid: number): string {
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

export function newWorkerOwner(): WorkerOwner {
  return { pid: process.pid, host: hostname(), id: randomUUID(), started: processStart(process.pid) };
}

export function readWorker(path: string): WorkerOwner | number | null {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text ? JSON.parse(text) : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export function liveWorker(owner: WorkerOwner | number | null): number | null {
  if (owner === null) return null;
  // 구버전의 숫자 파일에는 시작 시각이 없다. 살아 있는 프로세스는 보수적으로 보호한다.
  if (typeof owner === "number") return owner > 0 && pidAlive(owner) ? owner : null;
  if (owner.host !== hostname()) throw new Error(`worker belongs to another host: ${owner.host}`);
  if (!pidAlive(owner.pid)) return null;
  try {
    return processStart(owner.pid) === owner.started ? owner.pid : null;
  } catch (err) {
    if (!pidAlive(owner.pid)) return null;
    throw err;
  }
}
