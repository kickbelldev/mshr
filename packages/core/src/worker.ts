import { currentPlan } from "./plan.js";
import { acquireWorker, releaseWorker } from "./lifecycle.js";
import { runWorker, type WorkerOptions } from "./engine.js";
import { hasPendingWork } from "./reshape.js";
import { deriveState } from "./state.js";
import type { Store } from "./store.js";

/**
 * 워커 프로세스의 본체. 잠금을 잡은 워커 하나만 실행된다.
 * 잠금을 놓은 뒤 한 번 더 확인해서, 그 사이에 msh done이 남긴 일(새 노드, 적용할 모양 변경)을 놓치지 않는다.
 * 이번 실행 동안 기록이 늘지 않았으면 다시 돌지 않는다: 같은 상태로 다시 돌아도 할 일이 생기지 않는다
 * (budget에 멈춘 노드처럼 기록 없이 남는 일에서 끝없이 돌지 않게).
 */
export async function workerMain(store: Store, opts: WorkerOptions = {}, planId = currentPlan(store.events())?.id): Promise<void> {
  for (;;) {
    if (!planId) return;
    const owner = acquireWorker(store, planId);
    if (!owner) return;
    const before = store.events().length;
    try {
      await runWorker(store, opts);
      opts.onTick?.();
    } finally {
      releaseWorker(store, owner);
    }
    const afterEvents = store.events();
    if (afterEvents.length <= before || !hasPendingWork(deriveState(afterEvents), afterEvents, store)) return;
  }
}
