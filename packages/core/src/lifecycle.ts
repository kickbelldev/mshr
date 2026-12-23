import { claimWorker, withWorkerStatus } from "./worker-file.js";
export { workerPid, releaseWorker } from "./worker-file.js";
import { deriveState } from "./state.js";
import { currentPlan } from "./plan.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

type PlanResult = { kind: "foreign" | "corrupt"; warning: string } | { kind: "running" } | { kind: "conflict"; source: string } | { kind: "planned" };

/** 검증된 계획을 등록한다. 교체 조건과 워커 소유권은 같은 잠금 안에서 판단한다. */
export function installPlan(store: Store, graph: GraphSpec, source: string, replace = false): PlanResult {
  return withWorkerStatus(store, status => {
    if ("warning" in status) return { kind: status.kind, warning: status.warning };
    if (status.kind === "live") return { kind: "running" };
    const events = store.events();
    const last = currentPlan(events)?.event;
    const previous = last?.type === "plan" ? (last.source ?? "mshr.yaml") : undefined;
    if (previous && previous !== source && !replace) return { kind: "conflict", source: previous };
    store.append({ type: "plan", graph, source });
    return { kind: "planned" };
  });
}

/** 그래프를 다시 평가하게 한다. held: 누가 맡고 있어서 다시 나눠 주지 않는 노드. */
export function beginRun(store: Store) {
  return withWorkerStatus(store, status => {
    const planId = currentPlan(store.events())?.id;
    if (!planId) return null;
    if ("warning" in status) throw new Error(status.warning);
    const wasRunning = status.kind === "live";
    store.append({ type: "reset" });
    const held = [...deriveState(store.events()).nodes].filter(([, ns]) => ns.status === "claimed").map(([id]) => id);
    return { planId, wasRunning, held };
  });
}

export function acquireWorker(store: Store, planId: string) {
  return claimWorker(store, () => {
    const events = store.events();
    if (currentPlan(events)?.id !== planId) return false;
    const state = deriveState(events);
    if (state.stopped) return false;
    const orphans = [...state.nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
    if (orphans.length > 0) store.append({ type: "requeue", ids: orphans });
    return true;
  });
}
