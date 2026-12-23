import { currentPlan } from "./plan.js";
import { acquireWorker, releaseWorker } from "./lifecycle.js";
import { runWorker, type WorkerOptions } from "./engine.js";
import { endStrayProcesses } from "./run-process.js";
import { pauseRun } from "./stop.js";
import { hasPendingWork } from "./reshape.js";
import { deriveState } from "./state.js";
import type { Store } from "./store.js";

/**
 * 워커 프로세스의 본체. 잠금을 잡은 워커 하나만 실행된다.
 * 잠금을 놓은 뒤 한 번 더 확인해서, 그 사이에 msh done이 남긴 일(새 노드, 적용할 모양 변경)을 놓치지 않는다.
 * 이번 실행 동안 기록이 늘지 않았으면 다시 돌지 않는다: 같은 상태로 다시 돌아도 할 일이 생기지 않는다
 * (budget에 멈춘 노드처럼 기록 없이 남는 일에서 끝없이 돌지 않게).
 *
 * 종료 신호(Ctrl-C, kill)를 받으면 msh stop처럼 그래프를 멈추고, 돌던 노드의 프로세스를 끝낸 뒤 그 신호를 돌려준다.
 * 두 번째 신호는 워커를 바로 끝낸다. 그때 남은 프로세스는 다음 워커나 msh stop이 끝낸다.
 */
export async function workerMain(store: Store, opts: WorkerOptions = {}, planId = currentPlan(store.events())?.id): Promise<NodeJS.Signals | undefined> {
  let interrupted: NodeJS.Signals | undefined;
  const ignore = () => {
    for (const s of SIGNALS) process.off(s, onSignal);
  };
  const onSignal = (signal: NodeJS.Signals) => {
    ignore();
    interrupted = signal;
    pauseRun(store, `the worker received ${signal}`);
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    await work(store, opts, planId);
  } finally {
    ignore();
  }
  return interrupted;
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

async function work(store: Store, opts: WorkerOptions, planId: string | undefined): Promise<void> {
  for (;;) {
    if (!planId) return;
    const owner = acquireWorker(store, planId);
    if (!owner) return;
    const before = store.events().length;
    try {
      // 죽은 워커가 남긴 프로세스를 먼저 끝낸다: 같은 명령이 두 개 돌지 않게.
      await endStrayProcesses(store);
      await runWorker(store, opts);
      opts.onTick?.();
    } finally {
      releaseWorker(store, owner);
    }
    const afterEvents = store.events();
    if (afterEvents.length <= before || !hasPendingWork(deriveState(afterEvents), afterEvents, store)) return;
  }
}
