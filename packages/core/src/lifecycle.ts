import { mshCommand } from "./commands.js";
import { claimWorker, withWorkerStatus } from "./worker-file.js";
export { workerPid, releaseWorker } from "./worker-file.js";
import { deriveState } from "./state.js";
import { currentPlan } from "./plan.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

type PlanResult = { kind: "foreign" } | { kind: "running" } | { kind: "conflict"; source: string } | { kind: "planned" };

/** 검증된 계획을 등록한다. 교체 조건과 워커 소유권은 같은 잠금 안에서 판단한다. */
export function installPlan(store: Store, graph: GraphSpec, source: string, replace = false): PlanResult {
  return withWorkerStatus(store, status => {
    if (status.kind === "foreign") return { kind: "foreign" };
    if (status.kind === "live") return { kind: "running" };
    const events = store.events();
    const last = currentPlan(events)?.event;
    const previous = last?.type === "plan" ? (last.source ?? "mshr.yaml") : undefined;
    if (previous && previous !== source && !replace) return { kind: "conflict", source: previous };
    store.append({ type: "plan", graph, source });
    return { kind: "planned" };
  });
}

export function beginRun(store: Store) {
  return withWorkerStatus(store, status => {
    const planId = currentPlan(store.events())?.id;
    if (!planId) return null;
    if (status.kind === "foreign") throw new Error(`worker belongs to another host; confirm it has stopped before using ${mshCommand("unlock")}`);
    const wasRunning = status.kind === "live";
    store.append({ type: "reset" });
    return { planId, wasRunning };
  });
}

export function acquireWorker(store: Store, planId: string) {
  return claimWorker(store, () => {
    const events = store.events();
    if (currentPlan(events)?.id !== planId) return false;
    const orphans = [...deriveState(events).nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
    if (orphans.length > 0) store.append({ type: "requeue", ids: orphans });
    return true;
  });
}
