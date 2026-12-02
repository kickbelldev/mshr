import { writeCursor } from "./cursor.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import { liveWorker, newWorkerOwner, readWorker, type WorkerOwner } from "./worker-owner.js";
import { deriveState } from "./state.js";
import { currentPlan } from "./plan.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

const pidPath = (store: Store) => join(store.dir, "worker.pid");

export function workerPid(store: Store): number | null {
  return liveWorker(readWorker(pidPath(store)));
}

type PlanResult = { kind: "running" } | { kind: "conflict"; source: string } | { kind: "planned"; cursor: number };

/** 검증된 계획을 등록한다. 교체 조건과 워커 소유권은 같은 잠금 안에서 판단한다. */
export function installPlan(store: Store, graph: GraphSpec, source: string, replace = false): PlanResult {
  return store.withLock(() => {
    if (workerPid(store) !== null) return { kind: "running" };
    const events = store.events();
    const last = currentPlan(events)?.event;
    const previous = last?.type === "plan" ? (last.source ?? "mshr.yaml") : undefined;
    if (previous && previous !== source && !replace) return { kind: "conflict", source: previous };
    store.append({ type: "plan", graph, source });
    writeCursor(store, events.length + 1);
    return { kind: "planned", cursor: events.length + 1 };
  });
}

export function beginRun(store: Store) {
  return store.withLock(() => {
    const planId = currentPlan(store.events())?.id;
    if (!planId) return null;
    const wasRunning = workerPid(store) !== null;
    store.append({ type: "reset" });
    return { planId, wasRunning };
  });
}

export function acquireWorker(store: Store, planId: string): WorkerOwner | null {
  return store.withLock(() => {
    const events = store.events();
    if (currentPlan(events)?.id !== planId || workerPid(store) !== null) return null;
    const owner = newWorkerOwner();
    const orphans = [...deriveState(events).nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
    if (orphans.length > 0) store.append({ type: "requeue", ids: orphans });
    replaceFile(pidPath(store), JSON.stringify(owner));
    return owner;
  });
}

export function releaseWorker(store: Store, owner: WorkerOwner): void {
  store.withLock(() => {
    const current = readWorker(pidPath(store));
    if (current && typeof current !== "number" && current.id === owner.id && current.pid === process.pid) rmSync(pidPath(store));
  });
}
