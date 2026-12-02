import { shellQuote } from "./terminal.js";
import { mshCommand } from "./commands.js";
import { readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import type { Store } from "./store.js";
import { localWorker, newWorkerOwner, type WorkerOwner } from "./worker-owner.js";

const path = (store: Store) => join(store.dir, "worker.pid");

class CorruptRecord {
  readonly pids: number[];

  constructor(readonly bytes: Buffer, pid?: number) {
    // 잘린 JSON에서도 살아 있는 PID의 흔적은 회수를 거절하는 데만 쓴다.
    const hints = [...bytes.toString("utf8").matchAll(/"pid"\s*:\s*"?(\d+)/g)].map(m => Number(m[1]));
    this.pids = [...new Set([pid, ...hints].filter(validPid))];
  }
}

function validPid(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
}

function readWorker(path: string): WorkerOwner | number | CorruptRecord | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8").trim());
  } catch {
    return new CorruptRecord(bytes);
  }
  if (validPid(value)) return value;
  const owner = value as Partial<WorkerOwner> | null;
  if (!validPid(owner?.pid)) return new CorruptRecord(bytes);
  if (![owner.host, owner.started, owner.id].every(v => typeof v === "string" && v.trim())) {
    return new CorruptRecord(bytes, owner.pid);
  }
  return owner as WorkerOwner;
}

type WorkerRecord = ReturnType<typeof readWorker>;
type Status = { kind: "free" } | { kind: "live"; pid: number }
  | { kind: "foreign"; pid: number; warning: string } | { kind: "corrupt"; warning: string };

function recoveryCommand(store: Store, corrupt = false): string {
  const cmd = corrupt ? "unlock --corrupt-worker" : "unlock";
  return `${mshCommand(cmd, shellQuote(store.graph ?? "main"))} -C ${shellQuote(store.root)}`;
}

function corruptWarning(store: Store): string {
  return `invalid worker.pid; confirm all workers have stopped before using ${recoveryCommand(store, true)}`;
}

function inspect(store: Store, owner: WorkerRecord): Status {
  if (owner instanceof CorruptRecord) return { kind: "corrupt", warning: corruptWarning(store) };
  if (owner && typeof owner === "object" && owner.host !== hostname()) {
    return { kind: "foreign", pid: owner.pid, warning: `worker belongs to another host; confirm it has stopped before using ${recoveryCommand(store)}` };
  }
  const pid = localWorker(owner);
  return pid === null ? { kind: "free" } : { kind: "live", pid };
}

export function workerStatus(store: Store): Status {
  return inspect(store, readWorker(path(store)));
}

export function workerPid(store: Store): number | null {
  const status = workerStatus(store);
  if (status.kind === "corrupt") throw new Error(status.warning);
  return status.kind === "free" ? null : status.pid;
}

function unchanged(store: Store, previous: WorkerRecord): boolean {
  const current = readWorker(path(store));
  if (previous instanceof CorruptRecord) return current instanceof CorruptRecord && current.bytes.equals(previous.bytes);
  return !(current instanceof CorruptRecord) && JSON.stringify(current) === JSON.stringify(previous);
}

/** OS 조회는 잠금 밖에서 한다. 그 사이 소유자가 바뀌면 새 기록으로 다시 판단한다. */
export function withWorkerStatus<T>(store: Store, fn: (status: Status) => T): T {
  for (;;) {
    const previous = readWorker(path(store));
    const status = inspect(store, previous);
    const result = store.withLock(() => unchanged(store, previous) ? { value: fn(status) } : null);
    if (result) return result.value;
  }
}

export function claimWorker(store: Store, prepare: () => boolean): WorkerOwner | null {
  const owner = newWorkerOwner();
  return withWorkerStatus(store, status => {
    if (status.kind !== "free" || !prepare()) return null;
    replaceFile(path(store), JSON.stringify(owner));
    return owner;
  });
}

export function releaseWorker(store: Store, owner: WorkerOwner): void {
  store.withLock(() => {
    if (owner.pid === process.pid && unchanged(store, owner)) rmSync(path(store));
  });
}

/** 명시적 unlock에서만 다른 호스트 기록을 회수한다. 호스트명이 바뀐 로컬 워커도 보호한다. */
export function unlockWorker(store: Store, corruptOnly = false): string | undefined {
  const owner = readWorker(path(store));
  if (owner instanceof CorruptRecord) {
    if (!corruptOnly) throw new Error(corruptWarning(store));
    return store.withLock(() => {
      if (!unchanged(store, owner)) throw new Error("worker owner changed; try again");
      const live = owner.pids.find(pid => localWorker(pid) !== null);
      if (live) throw new Error(`worker pid ${live} is still running; worker record kept`);
      rmSync(path(store));
      return "corrupt worker.pid";
    });
  }
  if (corruptOnly) throw new Error("worker.pid is not corrupt; nothing removed");
  if (owner === null) return undefined;
  const pid = localWorker(owner);
  return store.withLock(() => {
    if (!unchanged(store, owner)) throw new Error("worker owner changed; try again");
    if (pid !== null) throw new Error(`worker pid ${pid} is still running; worker record kept`);
    rmSync(path(store));
    return typeof owner === "number" ? `worker pid ${owner}` : `worker pid ${owner.pid} on ${owner.host}`;
  });
}
