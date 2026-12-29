import { claimWorker, withWorkerStatus } from "./worker-file.js";
export { workerPid, releaseWorker } from "./worker-file.js";
import { deriveState, type GraphState } from "./state.js";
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

/** 이 계획을 이어 갈 워커가 필요한가. 워커가 없는 것을 확인한 잠금 안에서 부른다. */
function resumable(store: Store, planId: string): GraphState | null {
  const events = store.events();
  if (currentPlan(events)?.id !== planId) return null;
  const state = deriveState(events);
  return state.stopped ? null : state;
}

/** 죽은 워커가 돌리다 만 노드를 다시 대기시킨다. 워커가 없는 것을 확인한 잠금 안에서 부른다. */
function requeueOrphans(store: Store, state: GraphState): void {
  const ids = [...state.nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
  if (ids.length > 0) store.append({ type: "requeue", ids });
}

/**
 * 새 워커를 띄워야 하는가. 띄울 것이면 죽은 워커가 남긴 노드를 여기서 바로 대기시킨다: 새 워커가 소유권을 얻을 때까지
 * running으로 두면 그 사이의 msh wait가 워커도 할 일도 없는 그래프로 보고 idle을 알린다.
 */
export function requestWorker(store: Store, planId: string): { start: boolean; warning?: string } {
  return withWorkerStatus(store, status => {
    if ("warning" in status) return { start: false, warning: status.warning };
    const state = status.kind === "free" ? resumable(store, planId) : null;
    if (!state) return { start: false };
    requeueOrphans(store, state);
    return { start: true };
  });
}

export function acquireWorker(store: Store, planId: string) {
  return claimWorker(store, () => {
    const state = resumable(store, planId);
    if (!state) return false;
    // requestWorker를 거치지 않는 실행(msh run --foreground)과, 요청 뒤에 돌다 죽은 다른 워커를 위해 여기서도 확인한다.
    requeueOrphans(store, state);
    return true;
  });
}
