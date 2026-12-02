import { planIndex } from "./events.js";
import { acquireWorker, releaseWorker } from "./lifecycle.js";
import { runWorker, type WorkerOptions } from "./engine.js";
import { deriveState, launchable } from "./state.js";
import type { Store } from "./store.js";

/**
 * 워커 프로세스의 본체. 잠금을 잡은 워커 하나만 실행된다.
 * 잠금을 놓은 뒤 한 번 더 확인해서, 그 사이에 msh done이 남긴 일을 놓치지 않는다.
 */
export async function workerMain(store: Store, opts: WorkerOptions = {}, plan = planIndex(store.events())): Promise<void> {
  for (;;) {
    if (!acquireWorker(store, plan)) return;
    try {
      // 잠금을 잡았으니 running으로 남은 노드는 죽은 워커의 것이다.
      store.withLock(() => {
        const orphans = [...deriveState(store.events()).nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
        if (orphans.length > 0) store.append({ type: "requeue", ids: orphans });
      });
      await runWorker(store, opts);
      opts.onTick?.();
    } finally {
      releaseWorker(store);
    }
    if (launchable(deriveState(store.events())).length === 0) return;
  }
}
