import { spawn } from "node:child_process";
import { createWriteStream, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { cacheKey, sha256 } from "./hash.js";
import { deriveState, depOutputs, launchable } from "./state.js";
import type { Store } from "./store.js";
import type { NodeSpec } from "./types.js";

export interface WorkerOptions {
  concurrency?: number;
  /** 외부(msh done 등)에서 로그가 바뀌었는지 확인하는 주기(ms). */
  pollMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 준비된 노드를 레이어 대기 없이 바로 실행한다.
 * run 노드는 직접 실행하고, agent 노드는 캐시에 없으면 ready로 표시해 에이전트에게 넘긴다.
 * 실행 중인 노드도 없고 새로 시작할 노드도 없으면 반환한다 (agent 노드 완료는 msh done이 워커를 다시 깨운다).
 */
export async function runWorker(store: Store, opts: WorkerOptions = {}): Promise<void> {
  const concurrency = opts.concurrency ?? availableParallelism();
  const pollMs = opts.pollMs ?? 200;
  const running = new Map<string, Promise<void>>();

  for (;;) {
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return;

    let progressed = false;
    for (const id of launchable(state)) {
      if (running.has(id)) continue;
      const node = graph.nodes[id]!;
      const key = cacheKey(store.root, node, depOutputs(state, id));
      // run 노드는 inputs를 선언해야(빈 목록 포함) 캐시한다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으니 항상 실행한다.
      const cacheable = !state.nodes.get(id)?.force && (node.agent !== undefined || node.inputs !== undefined);
      const hit = cacheable ? store.cacheGet(key) : null;
      if (hit) {
        store.restoreLog(key, id);
        store.append({ type: "finish", id, status: "cached", key, ...hit });
        progressed = true;
        continue;
      }
      if (node.agent !== undefined) {
        store.append({ type: "ready", id, key });
        progressed = true;
        continue;
      }
      if (running.size >= concurrency) continue;
      store.append({ type: "start", id, key });
      const job = execNode(store, id, node, key).finally(() => running.delete(id));
      running.set(id, job);
      progressed = true;
    }

    if (progressed) continue;
    if (running.size === 0) return;
    await Promise.race([...running.values(), sleep(pollMs)]);
  }
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === "win32") process.kill(pid, "SIGTERM");
    else process.kill(-pid, "SIGTERM");
  } catch {
    // 이미 종료됨
  }
}

const SUMMARY_LINES = 5;

function summarize(exitCode: number, log: string): string {
  const lines = log.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const tail = lines.slice(-SUMMARY_LINES);
  return [`exit ${exitCode}`, ...tail].join("\n");
}

function execNode(store: Store, id: string, node: NodeSpec, key: string): Promise<void> {
  const logPath = store.logPath(id);
  return new Promise((done) => {
    const log = createWriteStream(logPath);
    const child = spawn(node.run!, {
      shell: true,
      cwd: resolve(store.root, node.cwd ?? "."),
      env: { ...process.env, ...node.env },
      stdio: ["ignore", "pipe", "pipe"],
      // 자체 프로세스 그룹으로 띄워서 타임아웃 때 셸의 자식까지 함께 종료한다.
      detached: process.platform !== "win32",
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });

    let timedOut = false;
    const timer = node.timeout
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, node.timeout * 1000)
      : undefined;

    const finish = (exitCode: number, note?: string) => {
      if (timer) clearTimeout(timer);
      log.end(() => {
        const text = readFileSync(logPath, "utf8");
        const outputHash = sha256(node.fingerprint === "exit" ? `${exitCode}` : `${exitCode}\n${text}`);
        let summary = summarize(exitCode, text);
        if (note) summary = `${note}\n${summary}`;
        if (exitCode === 0) {
          store.cachePut(key, { outputHash, summary, exitCode }, logPath);
          store.append({ type: "finish", id, status: "succeeded", key, outputHash, exitCode, summary });
        } else {
          store.append({ type: "finish", id, status: "failed", key, outputHash, exitCode, summary });
        }
        done();
      });
    };

    child.on("error", (err) => finish(127, `spawn error: ${err.message}`));
    child.on("close", (code, signal) => {
      if (timedOut) finish(124, `timed out after ${node.timeout}s`);
      else finish(code ?? (signal ? 128 : 1), signal ? `killed by ${signal}` : undefined);
    });
  });
}
