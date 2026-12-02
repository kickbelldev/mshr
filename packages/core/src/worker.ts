import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { runWorker, type WorkerOptions } from "./engine.js";
import { deriveState, launchable } from "./state.js";
import type { Store } from "./store.js";

const lockPath = (store: Store) => join(store.dir, "worker.pid");

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 살아 있는 워커의 pid. 없으면 null. */
export function workerPid(store: Store): number | null {
  try {
    const pid = Number(readFileSync(lockPath(store), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 && pidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

function acquire(store: Store): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(lockPath(store), "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      if (workerPid(store) !== null) return false;
      rmSync(lockPath(store), { force: true }); // 죽은 워커의 잠금
    }
  }
  return false;
}

function release(store: Store): void {
  try {
    if (readFileSync(lockPath(store), "utf8").trim() === String(process.pid)) rmSync(lockPath(store));
  } catch {
    // 이미 없음
  }
}

/**
 * 워커 프로세스의 본체. 잠금을 잡은 워커 하나만 실행된다.
 * 잠금을 놓은 뒤 한 번 더 확인해서, 그 사이에 msh done이 남긴 일을 놓치지 않는다.
 */
export async function workerMain(store: Store, opts: WorkerOptions = {}): Promise<void> {
  for (;;) {
    if (!acquire(store)) return;
    try {
      // 잠금을 잡았으니 running으로 남은 노드는 죽은 워커의 것이다.
      store.withLock(() => {
        const orphans = [...deriveState(store.events()).nodes].filter(([, ns]) => ns.status === "running").map(([id]) => id);
        if (orphans.length > 0) store.append({ type: "requeue", ids: orphans });
      });
      await runWorker(store, opts);
      opts.onTick?.();
    } finally {
      release(store);
    }
    if (launchable(deriveState(store.events())).length === 0) return;
  }
}
