import { currentPlan } from "./plan.js";
import { acquireWorker, releaseWorker } from "./lifecycle.js";
import { runWorker, type WorkerOptions } from "./engine.js";
import { deriveState, launchable } from "./state.js";
import type { Store } from "./store.js";

/**
 * 워커 프로세스의 본체. 잠금을 잡은 워커 하나만 실행된다.
 * 잠금을 놓은 뒤 한 번 더 확인해서, 그 사이에 msh done이 남긴 일을 놓치지 않는다.
 */
export async function workerMain(store: Store, opts: WorkerOptions = {}, planId = currentPlan(store.events())?.id): Promise<void> {
  for (;;) {
    if (!planId) return;
    const owner = acquireWorker(store, planId);
    if (!owner) return;
    try {
      await runWorker(store, opts);
      opts.onTick?.();
    } finally {
      releaseWorker(store, owner);
    }
    if (launchable(deriveState(store.events())).length === 0) return;
  }
}
