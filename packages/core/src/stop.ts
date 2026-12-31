import { setTimeout as sleep } from "node:timers/promises";
import { mshCommand } from "./commands.js";
import { endStrayProcesses, type RunProcess } from "./run-process.js";
import { deriveState, hasStarted } from "./state.js";
import type { Store } from "./store.js";
import { workerStatus } from "./worker-file.js";

/** 살아 있는 워커가 스스로 멈추기를 기다리는 시간. 넘으면 남은 프로세스를 직접 끝낸다. */
const WORKER_GRACE_MS = 5000;

export interface StopResult {
  /** 돌다가 멈춘 노드. */
  stopped: string[];
  /** 그래프 전체가 멈춘 상태인가 (msh run으로 이어 간다). */
  paused: boolean;
  /** 끝내지 못한 프로세스. */
  left: Pick<RunProcess, "node" | "pid">[];
  /** 전체를 멈췄는데 아직 끝나지 않은 워커. */
  worker?: number;
  /** 워커가 이 호스트의 것인지 알 수 없을 때의 안내. */
  warning?: string;
}

/** 그래프 전체를 멈춘다고 기록한다. 시작한 적이 없거나 이미 멈췄으면 아무것도 기록하지 않는다. */
export function pauseRun(store: Store, reason?: string): string[] {
  return store.withLock(() => {
    const events = store.events();
    const { graph, nodes } = deriveState(events);
    if (!graph || !hasStarted(events)) return [];
    store.append({ type: "stop", ...(reason ? { reason } : {}) });
    return [...nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
  });
}

/** 멈춘 노드 가운데 워커가 끝낼 것(running)과, 이 기록의 위치. */
function stopNodes(store: Store, ids: string[], by?: "user"): { since: number; running: string[] } {
  return store.withLock(() => {
    const events = store.events();
    const { nodes } = deriveState(events);
    for (const id of ids) {
      const status = nodes.get(id)?.status;
      if (status === undefined) throw new Error(`unknown node: ${id}. Nothing was stopped`);
      if (status === "claimed" && by && !nodes.get(id)!.claimedBy) continue;
      if (status === "claimed") throw new Error(`${id} is held by an agent, not run by msh; take it back with ${mshCommand(`release ${id}`)}. Nothing was stopped`);
      if (status !== "running") throw new Error(`${id} is not running (${status}). Nothing was stopped`);
    }
    store.append({ type: "stop", ids, ...(by ? { by } : {}) });
    return { since: events.length, running: ids.filter((id) => nodes.get(id)!.status === "running") };
  });
}

/**
 * 실행을 멈추고 프로세스가 끝날 때까지 기다린다. ids가 있으면 그 노드만 실패로 끝내고 나머지는 계속 돈다.
 * by: 사용자가 앱에서 직접 그 노드를 멈췄다. 서브에이전트가 맡은 노드도 멈춘다: 배정은 바로 끝나 늦은 결과를 받지 않고,
 * 서브에이전트는 msh가 끝낼 수 없어 리드에게 끝내라고 알린다(stoppedByUser). CLI로는 열지 않는다: 리드가 사용자의 이름으로 멈추지 않게.
 * 멈춤은 기록이 정하고, 프로세스는 살아 있는 워커가 끝낸다. 워커가 없거나 응답하지 않으면 여기서 끝낸다.
 */
export async function stopRun(store: Store, ids: string[] = [], by?: "user"): Promise<StopResult> {
  const nodes = [...new Set(ids)];
  const { since, running } = nodes.length ? stopNodes(store, nodes, by) : { since: 0, running: [] };
  const stopped = nodes.length ? nodes : pauseRun(store);
  const paused = () => deriveState(store.events()).stopped;
  const waiting = (): boolean => {
    if (workerStatus(store).kind !== "live") return false;
    if (!nodes.length) return paused(); // 그 사이 msh run이 이어 갔으면 워커는 계속 돈다
    const finished = new Set(store.events().slice(since).flatMap((e) => (e.type === "finish" ? [e.id] : [])));
    return running.some((id) => !finished.has(id));
  };
  for (const until = Date.now() + WORKER_GRACE_MS; waiting() && Date.now() < until; ) await sleep(100);
  const left = (await endStrayProcesses(store)).map(({ node, pid }) => ({ node, pid }));
  const worker = workerStatus(store);
  return {
    stopped, paused: paused(), left,
    ...(!nodes.length && worker.kind === "live" && paused() ? { worker: worker.pid } : {}),
    ...("warning" in worker ? { warning: worker.warning } : {}),
  };
}
