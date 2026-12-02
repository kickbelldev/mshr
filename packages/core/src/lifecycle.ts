import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import { pidAlive } from "./dir-lock.js";
import { planIndex } from "./events.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

const pidPath = (store: Store) => join(store.dir, "worker.pid");

export function workerPid(store: Store): number | null {
  try {
    const pid = Number(readFileSync(pidPath(store), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 && pidAlive(pid) ? pid : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

type PlanResult = { kind: "running" } | { kind: "conflict"; source: string } | { kind: "planned"; cursor: number };

/** 검증된 계획을 등록한다. 교체 조건과 워커 소유권은 같은 잠금 안에서 판단한다. */
export function installPlan(store: Store, graph: GraphSpec, source: string, replace = false): PlanResult {
  return store.withLock(() => {
    if (workerPid(store) !== null) return { kind: "running" };
    const events = store.events();
    const last = events[planIndex(events)];
    const previous = last?.type === "plan" ? (last.source ?? "mshr.yaml") : undefined;
    if (previous && previous !== source && !replace) return { kind: "conflict", source: previous };
    store.append({ type: "plan", graph, source });
    return { kind: "planned", cursor: events.length + 1 };
  });
}

export function beginRun(store: Store) {
  return store.withLock(() => {
    const plan = planIndex(store.events());
    if (plan < 0) return null;
    const wasRunning = workerPid(store) !== null;
    store.append({ type: "reset" });
    return { plan, wasRunning };
  });
}

export function acquireWorker(store: Store, plan: number): boolean {
  return store.withLock(() => {
    if (workerPid(store) !== null || planIndex(store.events()) !== plan) return false;
    replaceFile(pidPath(store), String(process.pid));
    return true;
  });
}

export function releaseWorker(store: Store): void {
  store.withLock(() => {
    if (workerPid(store) === process.pid) rmSync(pidPath(store));
  });
}
