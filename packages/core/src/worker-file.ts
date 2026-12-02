import { readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import type { Store } from "./store.js";
import { localWorker, newWorkerOwner, type WorkerOwner } from "./worker-owner.js";

const path = (store: Store) => join(store.dir, "worker.pid");
function readWorker(path: string): WorkerOwner | number | null {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text ? JSON.parse(text) : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

type WorkerRecord = ReturnType<typeof readWorker>;
type Status = { kind: "free" } | { kind: "live" | "foreign"; pid: number };

function inspect(owner: WorkerRecord): Status {
  if (owner && typeof owner === "object" && owner.host !== hostname()) return { kind: "foreign", pid: owner.pid };
  const pid = localWorker(owner);
  return pid === null ? { kind: "free" } : { kind: "live", pid };
}

export function workerPid(store: Store): number | null {
  const status = inspect(readWorker(path(store)));
  return status.kind === "free" ? null : status.pid;
}

function unchanged(store: Store, previous: WorkerRecord): boolean {
  return JSON.stringify(readWorker(path(store))) === JSON.stringify(previous);
}

/** OS 조회는 잠금 밖에서 한다. 그 사이 소유자가 바뀌면 새 기록으로 다시 판단한다. */
export function withWorkerStatus<T>(store: Store, fn: (status: Status) => T): T {
  for (;;) {
    const previous = readWorker(path(store));
    const status = inspect(previous);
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
export function unlockWorker(store: Store): string | undefined {
  const owner = readWorker(path(store));
  if (owner === null) return undefined;
  const pid = localWorker(owner);
  return store.withLock(() => {
    if (!unchanged(store, owner)) throw new Error("worker owner changed; try again");
    if (pid !== null) throw new Error(`worker pid ${pid} is still running; worker record kept`);
    rmSync(path(store));
    return typeof owner === "number" ? `worker pid ${owner}` : `worker pid ${owner.pid} on ${owner.host}`;
  });
}
