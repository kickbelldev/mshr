import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isTerminal, deriveState, type GraphState } from "./state.js";
import { poolOf } from "./runners.js";
import type { Store } from "./store.js";
import type { TerminalAdapter } from "./terminal.js";

/**
 * 세션: 오래 떠 있는 대화형 에이전트. msh work로 자기 풀의 agent 노드를 가져가 처리한다.
 * term이 있으면 msh가 띄운 세션이라 살아 있는지 확인하고, 놀고 있으면 입력을 넣어 깨울 수 있다.
 */
export interface SessionInfo {
  pool: string;
  /** 터미널 어댑터 이름. 사람이 직접 연 세션이면 없음. */
  term?: string;
  target?: string;
  group?: string;
  state: "starting" | "busy" | "idle" | "done" | "nudged" | "dead";
  task?: string;
  lastSeen: string;
  nudgedAt?: string;
}

export type Sessions = Record<string, SessionInfo>;

const path = (store: Store) => join(store.dir, "sessions.json");

export function loadSessions(store: Store): Sessions {
  if (!existsSync(path(store))) return {};
  try {
    return JSON.parse(readFileSync(path(store), "utf8")) as Sessions;
  } catch {
    return {};
  }
}

export function saveSessions(store: Store, sessions: Sessions): void {
  const tmp = `${path(store)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(sessions, null, 2) + "\n");
  renameSync(tmp, path(store));
}

export function updateSession(store: Store, name: string, patch: Partial<SessionInfo> & { pool?: string }): SessionInfo {
  const sessions = loadSessions(store);
  const prev = sessions[name];
  const next: SessionInfo = {
    state: "idle",
    pool: patch.pool ?? prev?.pool ?? "default",
    ...prev,
    ...patch,
    lastSeen: new Date().toISOString(),
  } as SessionInfo;
  sessions[name] = next;
  saveSessions(store, sessions);
  return next;
}

/** 풀에 남은 일: ready(아직 claim 안 됨), 나중에 ready가 될 수 있는 것. */
export function poolWork(state: GraphState, pool: string): { ready: string[]; open: string[] } {
  const graph = state.graph;
  const ready: string[] = [];
  const open: string[] = [];
  if (!graph) return { ready, open };
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (poolOf(graph, node) !== pool) continue;
    const s = state.nodes.get(id)?.status ?? "pending";
    if (s === "ready") ready.push(id);
    if (!isTerminal(s)) open.push(id);
  }
  return { ready, open };
}

export interface DispatchResult {
  released: string[];
  nudged: string[];
  dead: string[];
}

const NUDGE_AFTER_MS = 3_000;
const RENUDGE_MS = 60_000;

export function nudgeText(name: string, pool: string): string {
  return `[msh] Tasks are ready for pool ${pool}. Run: msh work --pool ${pool} --as ${name}`;
}

/**
 * 세션 상태를 맞춘다: 죽은 세션의 claim을 풀고, 일이 있는데 놀고 있는 세션을 깨운다.
 * adapters에 없는 터미널의 세션은 건드리지 않는다.
 */
export function reconcileSessions(store: Store, adapters: Record<string, TerminalAdapter>): DispatchResult {
  const result: DispatchResult = { released: [], nudged: [], dead: [] };
  const sessions = loadSessions(store);
  if (Object.keys(sessions).length === 0) return result;
  let state = deriveState(store.events());
  let changed = false;
  const now = Date.now();

  for (const [name, s] of Object.entries(sessions)) {
    if (s.state === "dead" || !s.term || !s.target) continue;
    const adapter = adapters[s.term];
    if (!adapter) continue;
    if (!adapter.alive(s.target)) {
      s.state = "dead";
      changed = true;
      result.dead.push(name);
      const mine = [...state.nodes].filter(([, ns]) => ns.status === "claimed" && ns.claimedBy === name).map(([id]) => id);
      if (mine.length > 0) {
        store.append({ type: "release", ids: mine, reason: `session ${name} is gone` });
        result.released.push(...mine);
        state = deriveState(store.events());
      }
    }
  }

  for (const [name, s] of Object.entries(sessions)) {
    if (!s.term || !s.target || !adapters[s.term]) continue;
    if (s.state !== "idle" && s.state !== "done" && s.state !== "nudged" && s.state !== "starting") continue;
    if (s.state === "starting") continue; // 첫 msh work를 아직 안 부름
    const busy = [...state.nodes.values()].some((ns) => ns.status === "claimed" && ns.claimedBy === name);
    if (busy) continue;
    if (poolWork(state, s.pool).ready.length === 0) continue;
    if (now - Date.parse(s.lastSeen) < NUDGE_AFTER_MS) continue;
    if (s.state === "nudged" && s.nudgedAt && now - Date.parse(s.nudgedAt) < RENUDGE_MS) continue;
    adapters[s.term]!.send(s.target, nudgeText(name, s.pool));
    s.state = "nudged";
    s.nudgedAt = new Date().toISOString();
    changed = true;
    result.nudged.push(name);
  }

  if (changed) {
    // 다른 프로세스가 그 사이에 쓴 세션은 덮어쓰지 않는다.
    const latest = loadSessions(store);
    for (const [name, s] of Object.entries(sessions)) {
      const cur = latest[name];
      if (!cur || cur.lastSeen === s.lastSeen) latest[name] = s;
    }
    saveSessions(store, latest);
  }
  return result;
}

export function bootPrompt(name: string, pool: string): string {
  return [
    `You are msh worker session "${name}" in pool "${pool}". Other sessions work in this directory at the same time.`,
    `Loop: run \`msh work --pool ${pool} --as ${name}\`. It waits for a task and prints it.`,
    "Do only that task and change only the files it names.",
    `Then run \`msh done <id> --summary "<at most 5 lines>"\` (or \`msh fail <id> --reason "..."\`) and run msh work again.`,
    "If msh work says no tasks are left, stop. If it says no task yet, stop and wait; msh will message you when work is ready.",
  ].join(" ");
}
