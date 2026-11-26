import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  bootPrompt,
  claimAgentNode,
  deriveState,
  describeTask,
  loadAdapter,
  loadSessions,
  poolWork,
  reconcileSessions,
  saveSessions,
  updateSession,
  type Store,
  type TerminalAdapter,
} from "@mshr/core";
import { renderTask } from "./render.js";

/** 세션에서 띄울 대화형 에이전트. 첫 메시지(작업 루프 안내)는 $MSHR_BOOT_FILE에 있다. */
export const SESSION_AGENTS: Record<string, string> = {
  claude: 'claude "$(cat "$MSHR_BOOT_FILE")"',
  codex: 'codex "$(cat "$MSHR_BOOT_FILE")"',
};

const adapters: Record<string, TerminalAdapter> = {};

/** 등록된 세션들이 쓰는 터미널 어댑터를 불러온다. 없는 패키지는 건너뛴다. */
export async function sessionAdapters(store: Store): Promise<Record<string, TerminalAdapter>> {
  for (const s of Object.values(loadSessions(store))) {
    if (!s.term || adapters[s.term]) continue;
    try {
      adapters[s.term] = await loadAdapter(s.term);
    } catch {
      // 어댑터가 설치되지 않음: 그 세션은 확인/깨우기 없이 둔다
    }
  }
  return adapters;
}

let lastReconcile = 0;
/** 너무 자주 터미널을 두드리지 않게 2초 간격으로만 세션을 맞춘다. */
export function throttledReconcile(store: Store, ads: Record<string, TerminalAdapter>): void {
  if (Date.now() - lastReconcile < 2000) return;
  lastReconcile = Date.now();
  try {
    reconcileSessions(store, ads);
  } catch {
    // 세션 확인 실패는 실행을 막지 않는다
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface WorkResult {
  text: string;
  data: unknown;
}

/** msh work: 풀의 다음 작업을 기다렸다가 claim해서 보여 준다. */
export async function work(store: Store, pool: string, name: string, timeoutSec: number, onDone: () => void): Promise<WorkResult> {
  updateSession(store, name, { pool, state: "idle", task: undefined });
  const deadline = Date.now() + timeoutSec * 1000;
  const ads = await sessionAdapters(store);
  for (;;) {
    const task = claimAgentNode(store, { pool, by: name });
    if (task) {
      updateSession(store, name, { state: "busy", task: task.id });
      onDone();
      return {
        text: `${renderTask(task)}\nthen run: msh work --pool ${pool} --as ${name}`,
        data: { task },
      };
    }
    const { open } = poolWork(deriveState(store.events()), pool);
    if (open.length === 0) {
      updateSession(store, name, { state: "done" });
      return { text: `no tasks left in pool ${pool}. you can stop.`, data: { task: null, done: true } };
    }
    if (Date.now() >= deadline) {
      updateSession(store, name, { state: "idle" });
      return {
        text: `no task yet in pool ${pool} (${open.length} waiting on other steps). stop here; msh will message you, or run msh work again.`,
        data: { task: null, done: false },
      };
    }
    throttledReconcile(store, ads);
    await sleep(500);
  }
}

export function taskText(store: Store, id: string): WorkResult {
  const task = describeTask(deriveState(store.events()), id);
  if (!task) throw new Error(`not an agent node: ${id}`);
  return { text: renderTask(task), data: { task } };
}

export interface UpOptions {
  pool: string;
  count: number;
  agent: string;
  term: string;
  group: string;
}

/** msh sessions up: 터미널 어댑터로 대화형 세션을 띄워 풀에 등록한다. */
export async function sessionsUp(store: Store, opts: UpOptions): Promise<WorkResult> {
  const adapter = await loadAdapter(opts.term);
  const command = SESSION_AGENTS[opts.agent] ?? opts.agent;
  const existing = loadSessions(store);
  const names: string[] = [];
  for (let i = 1; names.length < opts.count; i++) {
    const name = `${opts.pool}-${i}`;
    if (existing[name] && existing[name]!.state !== "dead") continue;
    const bootFile = join(store.runDir(`_session-${name}`), "boot.md");
    writeFileSync(bootFile, bootPrompt(name, opts.pool) + "\n");
    const target = adapter.spawn({
      group: opts.group,
      name,
      cwd: store.root,
      command,
      env: { MSHR_BOOT_FILE: bootFile, MSHR_SESSION: name, MSHR_POOL: opts.pool },
    });
    updateSession(store, name, { pool: opts.pool, term: adapter.name, target, group: opts.group, state: "starting" });
    names.push(name);
  }
  return {
    text: `started ${names.join(", ")} in pool ${opts.pool}. watch: ${adapter.attachHint(opts.group)}`,
    data: { sessions: names },
  };
}

export async function sessionsDown(store: Store, pool?: string): Promise<WorkResult> {
  const sessions = loadSessions(store);
  const stopped: string[] = [];
  for (const [name, s] of Object.entries(sessions)) {
    if (pool && s.pool !== pool) continue;
    if (s.term && s.target && s.state !== "dead") {
      try {
        (await loadAdapter(s.term)).close(s.target);
      } catch {
        // 이미 없음
      }
    }
    delete sessions[name];
    stopped.push(name);
  }
  saveSessions(store, sessions);
  const state = deriveState(store.events());
  const claimed = [...state.nodes]
    .filter(([, ns]) => ns.status === "claimed" && ns.claimedBy && stopped.includes(ns.claimedBy))
    .map(([id]) => id);
  if (claimed.length > 0) store.append({ type: "release", ids: claimed, reason: "sessions stopped" });
  return { text: `stopped ${stopped.length} session(s)`, data: { stopped } };
}

export function sessionsList(store: Store): WorkResult {
  const sessions = loadSessions(store);
  const state = deriveState(store.events());
  const rows = Object.entries(sessions).map(([name, s]) => {
    const task = [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimedBy === name)?.[0];
    return `${name.padEnd(12)} ${s.pool.padEnd(10)} ${s.state.padEnd(8)} ${task ? `task ${task}` : ""} ${s.term ? `(${s.term})` : "(manual)"}`.trimEnd();
  });
  return { text: rows.length > 0 ? rows.join("\n") : "no sessions", data: { sessions } };
}

/** 세션이 claim한 노드를 끝냈을 때 세션 상태를 idle로. */
export function markSessionFree(store: Store, claimedBy: string | undefined): void {
  if (!claimedBy) return;
  const sessions = loadSessions(store);
  if (sessions[claimedBy]) updateSession(store, claimedBy, { state: "idle", task: undefined });
}
