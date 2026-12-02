import { transition } from "./assign.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import { canTake, routeOf } from "./runners.js";
import { deriveState, isTerminal, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { SessionStatus, TerminalAdapter } from "./terminal.js";
import type { GraphSpec } from "./types.js";

/**
 * 멤버: 팀 하나에 소속되고 역할을 하나 이상 가진 대화형 에이전트 세션.
 * msh work로 자기 팀·역할에 맞는 노드를 받는다. term이 있으면 msh가 띄운 세션이라
 * 살아 있는지 확인하고, 일이 있는데 놀고 있으면 입력을 넣어 깨운다.
 */
export interface MemberInfo {
  /**
   * 이 세션의 고유 id. 등록할 때 core가 발급한다 (newMember). 같은 이름을 다시 써도 새 세션은 새 id를 받는다.
   * 배정, 배정 회수, worktree 경로, 멤버 정보 갱신은 이름이 아니라 이 id로 그 세션을 가리킨다.
   */
  session: string;
  team: string;
  roles: string[];
  term?: string;
  target?: string;
  group?: string;
  state: "starting" | "busy" | "idle" | "nudged" | "dead";
  lastSeen: string;
  nudgedAt?: string;
  /** 작업 중에 이동이 요청됨: 지금 노드를 끝내면 이 팀으로 옮긴다. */
  moveTo?: string;
  /** 화면에 사람의 입력을 기다리는 프롬프트가 보임 (권한 확인, 폴더 신뢰 등). */
  attention?: string;
  /** isolation: worktree일 때 이 멤버의 작업 공간. 지금 하는 일과 반영 기준은 배정(이벤트 로그)에 있다. */
  worktree?: string;
}

export type Members = Record<string, MemberInfo>;

export const DEFAULT_MAX_MEMBERS = 8;
export const DEFAULT_MAX_PER_TEAM = 4;

const path = (store: Store) => join(store.dir, "members.json");

export function loadMembers(store: Store): Members {
  if (!existsSync(path(store))) return {};
  try {
    return JSON.parse(readFileSync(path(store), "utf8")) as Members;
  } catch {
    return {};
  }
}

function saveMembers(store: Store, members: Members): void {
  const tmp = `${path(store)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(members, null, 2) + "\n");
  renameSync(tmp, path(store));
}

/**
 * members.json을 고친다. 늘 이 함수로: 그래프 잠금 안에서 최신 파일과 지금 상태를 읽고, fn이 고친 것을 저장한다.
 * 확인(예: 쥔 노드가 있는가, 팀 인원)과 쓰기가 같은 잠금 안이라, 그 사이 다른 프로세스의 기록과 엇갈리지 않는다.
 */
export function editMembers<T>(store: Store, fn: (members: Members, state: GraphState) => T): T {
  return store.withLock(() => {
    const members = loadMembers(store);
    const out = fn(members, deriveState(store.events()));
    saveMembers(store, members);
    return out;
  });
}

/** 새 멤버 세션 하나 (새 session id). 등록은 늘 이것으로 만든다. */
export function newMember(fields: Omit<MemberInfo, "session" | "lastSeen" | "state"> & Partial<Pick<MemberInfo, "state">>): MemberInfo {
  return { state: "idle", ...fields, session: randomUUID(), lastSeen: new Date().toISOString() };
}

/** 멤버 정보를 고친다. 없으면 새 세션으로 등록한다 (team과 roles가 있어야 한다). session은 바꾸지 않는다. */
export function updateMember(store: Store, name: string, patch: Partial<Omit<MemberInfo, "session">>): MemberInfo {
  return editMembers(store, (members) => {
    const prev = members[name];
    if (!prev && (!patch.team || !patch.roles)) throw new Error(`unknown member ${name}: give --team and --role`);
    const next: MemberInfo = prev
      ? { ...prev, ...patch, session: prev.session, lastSeen: new Date().toISOString() }
      : { ...newMember({ team: patch.team!, roles: patch.roles!, ...patch }), ...(patch.state ? { state: patch.state } : {}) };
    members[name] = next;
    return next;
  });
}

/** 세션 member가 지금 등록돼 있는가 (같은 이름의 다른 세션이면 아니다). 아니면 등록 정보, 맞으면 그 정보. */
export function currentSession(members: Members, ref: { name: string; session: string }): MemberInfo | undefined {
  const m = members[ref.name];
  return m && m.session === ref.session && m.state !== "dead" ? m : undefined;
}

const alive = (m: MemberInfo) => m.state !== "dead";

/** 멤버를 더 둘 수 있는지 검사한다. 안 되면 이유를 던진다. */
export function checkHire(graph: GraphSpec, members: Members, team: string, count: number, except?: string): void {
  if (!(team in (graph.teams ?? {}))) throw new Error(`unknown team: ${team}. add it first: msh team add ${team}`);
  const live = Object.entries(members).filter(([n, m]) => alive(m) && n !== except);
  const max = graph.org?.maxMembers ?? DEFAULT_MAX_MEMBERS;
  const perTeam = graph.org?.maxPerTeam ?? DEFAULT_MAX_PER_TEAM;
  if (live.length + count > max) throw new Error(`member limit: ${live.length}/${max} already (org.maxMembers)`);
  const inTeam = live.filter(([, m]) => m.team === team).length;
  if (inTeam + count > perTeam) throw new Error(`team ${team} limit: ${inTeam}/${perTeam} already (org.maxPerTeam)`);
}

/** 멤버가 지금 맡을 수 있는 준비된 노드, 그리고 팀에 아직 안 끝난 노드. */
export function memberWork(state: GraphState, m: { name?: string; team: string; roles: string[] }): { ready: string[]; open: string[] } {
  const graph = state.graph;
  const ready: string[] = [];
  const open: string[] = [];
  if (!graph) return { ready, open };
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!canTake(graph, node, m)) continue;
    const s = state.nodes.get(id)?.status ?? "pending";
    if (s === "ready") ready.push(id);
    if (!isTerminal(s)) open.push(id);
  }
  return { ready, open };
}

const busyWith = (state: GraphState, name: string) =>
  [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimedBy === name)?.[0];
/** 그 세션이 쥔 노드 (이름이 같은 다른 세션의 배정은 세지 않는다). */
const heldBySession = (state: GraphState, session: string) =>
  [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimSession === session)?.[0];

/**
 * 멤버의 지금 상태. 무엇을 쥐고 있는지는 이벤트(claim)에서만 나온다: 쥔 노드가 있으면 busy,
 * 없으면 members.json의 세션 상태 (busy로 남아 있어도 쥔 것이 없으면 idle).
 * 사람에게 보이는 표와 JSON 출력이 모두 이것을 쓴다.
 */
export function memberStatus(state: GraphState, name: string, m: MemberInfo): { state: MemberInfo["state"]; task?: string } {
  const task = busyWith(state, name);
  if (task) return { state: "busy", task };
  return { state: m.state === "busy" ? "idle" : m.state };
}

/** 대화형 에이전트가 사람의 확인을 기다릴 때 화면에 보이는 문구. */
const ATTENTION_PATTERNS = [
  /Do you want to proceed\?/i,
  /Yes, I trust this folder/i,
  /Do you want to (make this edit|create|allow)/i,
  /\(y\/n\)/i,
  /Press Enter to continue/i,
  /Allow command\?/i,
  /approval required/i,
];

/** 화면 마지막 부분에서 사람의 입력을 기다리는 문구를 찾는다. */
export function attentionLine(screen: string): string | undefined {
  const tail = screen.split("\n").filter((l) => l.trim() !== "").slice(-15);
  return tail.find((l) => ATTENTION_PATTERNS.some((p) => p.test(l)))?.trim();
}

const NUDGE_AFTER_MS = 3_000;
const STARTING_TOO_LONG_MS = 120_000;
const RENUDGE_MS = 60_000;

export function nudgeText(name: string): string {
  return `[msh] Work is ready for you. Run: msh work --as ${name}`;
}

export interface ReconcileResult {
  released: string[];
  nudged: string[];
  dead: string[];
  moved: string[];
}

/**
 * 멤버 상태를 맞춘다: 죽은 멤버의 노드를 풀고, 미뤄 둔 이동을 적용하고, 일이 있는데 놀고 있는 멤버를 깨운다.
 * adapters에 없는 터미널의 멤버는 확인하지 않는다.
 */
export function reconcileMembers(store: Store, adapters: Record<string, TerminalAdapter>): ReconcileResult {
  const result: ReconcileResult = { released: [], nudged: [], dead: [], moved: [] };
  const seen = loadMembers(store);
  if (Object.keys(seen).length === 0) return result;
  const now = Date.now();

  /**
   * 세션별로 이번에 알아낸 것. 기록할 때 그 이름이 아직 같은 세션일 때만, 이 필드만 반영한다
   * (그 사이 다른 프로세스가 바꾼 팀이나 지운 멤버를 오래된 사본으로 되돌리지 않게).
   */
  const patches = new Map<string, { session: string; patch: Partial<MemberInfo>; attention?: string | null }>();
  const note = (name: string, session: string, patch: Partial<MemberInfo>, attention?: string | null) => {
    const p = patches.get(name) ?? { session, patch: {} };
    Object.assign(p.patch, patch);
    if (attention !== undefined) p.attention = attention;
    patches.set(name, p);
  };

  // 1. 살펴보기 (터미널을 읽기만 한다). 어댑터가 status()로 알려 준 상태가 없으면 alive()와 화면으로 짐작한다.
  const reported = new Map<string, SessionStatus>();
  for (const [name, m] of Object.entries(seen)) {
    if (!alive(m) || !m.term || !m.target) continue;
    const adapter = adapters[m.term];
    if (!adapter) continue;
    let st: SessionStatus | undefined;
    try {
      st = adapter.status?.(m.target);
    } catch {
      st = undefined;
    }
    if (st) reported.set(name, st);
    if (!(st ? st.state !== "exited" : adapter.alive(m.target))) {
      note(name, m.session, { state: "dead" });
      continue;
    }
    let line: string | undefined;
    if (st) line = st.state === "waiting" ? (st.detail ?? "waiting for an answer") : undefined;
    else {
      try {
        line = attentionLine(adapter.read(m.target, 60));
      } catch {
        line = undefined;
      }
    }
    if (line !== m.attention) note(name, m.session, {}, line ?? null);
  }

  // 2. 기록 (한 잠금 안에서): 알아낸 것을 같은 세션에만 반영하고, 죽은 세션의 배정을 그 세션 id로 거두고,
  //    미뤄 둔 이동은 그 세션이 쥔 노드가 없을 때만 적용한다.
  const record = () =>
    editMembers(store, (latest) => {
      for (const [name, { session, patch, attention }] of patches) {
        const cur = latest[name];
        if (!cur || cur.session !== session) continue;
        Object.assign(cur, patch);
        if (attention === null) delete cur.attention;
        else if (attention !== undefined) cur.attention = attention;
        if (patch.state === "dead") {
          result.dead.push(name);
          for (const e of transition(store, { type: "revoke", session, reason: `member ${name} is gone` })) if (e.type === "release") result.released.push(...e.ids);
        }
      }
      patches.clear();
      const state = deriveState(store.events());
      for (const [name, m] of Object.entries(latest)) {
        if (!alive(m) || !m.moveTo || heldBySession(state, m.session)) continue;
        m.team = m.moveTo;
        delete m.moveTo;
        result.moved.push(name);
      }
      return { members: structuredClone(latest), state };
    });
  const { members, state } = record();

  // 3. 깨우기 (터미널에 글을 보내는 부수 효과)는 기록된 상태를 보고 한 뒤, 깨운 사실을 다시 기록한다.
  for (const [name, m] of Object.entries(members)) {
    if (!alive(m) || !m.term || !m.target || !adapters[m.term] || m.attention) continue;
    if (heldBySession(state, m.session)) continue;
    if (m.state === "starting") continue;
    if (reported.get(name)?.state === "working") continue; // 턴 중에 보낸 글은 끼어들거나 큐에 쌓인다
    if (memberWork(state, { name, ...m }).ready.length === 0) continue;
    if (now - Date.parse(m.lastSeen) < NUDGE_AFTER_MS) continue;
    if (m.state === "nudged" && m.nudgedAt && now - Date.parse(m.nudgedAt) < RENUDGE_MS) continue;
    adapters[m.term]!.send(m.target, nudgeText(name));
    note(name, m.session, { state: "nudged", nudgedAt: new Date().toISOString() });
    result.nudged.push(name);
  }
  if (patches.size > 0) record();
  return result;
}

export function bootPrompt(name: string, team: string, roles: string[], owns: string[], worktree?: string): string {
  return [
    `You are "${name}", a member of team "${team}" with role(s) ${roles.join(", ")}, in a task graph run by msh.`,
    owns.length > 0 ? `Your team owns: ${owns.join(", ")}. Changes outside it are reported to the lead.` : "",
    worktree
      ? `You work in your own copy of the project (a git worktree at ${worktree}); other members do not see your edits until you finish a task with msh done, which applies them to the main tree. Do not commit, and do not edit the main project folder.`
      : "Other members work in this directory at the same time.",
    "Write and change files with your file editing tools, never with shell heredocs, echo or sed: shell edits stop for a permission prompt that nobody may be watching. Keep shell commands simple (msh, npm, node), one command per call, with no multi-line strings and no > or quotes inside arguments. For longer text (a note, a question, a summary), write it to a file under .mshr/tmp/ with your file tool and pass --file <path> instead of the text.",
    `Loop: run \`msh work --as ${name}\`. It waits for a task meant for you and prints it.`,
    "Do only that task. Then run the msh done command msh work printed with it (it carries your --claim token; or the msh fail command if you cannot finish) and run msh work again.",
    `If you need a decision from another role or team, ask: \`msh ask --role <role> "<question>" --as ${name} --wait\`.`,
    `Record conventions or decisions others in your role must follow: \`msh note --role <role> "<text>" --as ${name}\`.`,
    "If msh work says there is no task yet or none left, stop and wait; msh will message you when work is ready.",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---- 리드에게 주는 신호 ----

export type Signal =
  | { kind: "unassigned"; nodes: string[] }
  | { kind: "no-members"; team?: string; nodes: string[]; role?: string }
  | { kind: "imbalance"; team: string; waiting: number; idle: string[] }
  | { kind: "boundary"; node: string; team: string; files: { file: string; owner: string }[] }
  | { kind: "attention"; member: string; line: string }
  | { kind: "idle-members"; members: string[] }
  /**
   * 질문(msh ask)을 아무도 가져가지 않은 채 오래 둠. answerers는 답할 수 있는데 바쁜 멤버.
   * deadlock이면 답할 수 있는 멤버가 모두 자기 질문의 답을 기다리는 중이라 기다려도 풀리지 않는다.
   */
  | { kind: "stuck-ask"; node: string; asker: string; role: string; waitingSec: number; answerers: string[]; deadlock: boolean };

/** 질문이 이만큼 준비된 채로 남으면 리드에게 알린다. */
export const ASK_STALL_MS = 60_000;

/** 신호를 같은 상태로 되풀이 알리지 않기 위한 키. */
export function signalKey(s: Signal): string {
  switch (s.kind) {
    case "unassigned":
      return `unassigned:${s.nodes.join(",")}`;
    case "no-members":
      return `no-members:${s.team ?? "*"}:${s.role ?? ""}:${s.nodes.join(",")}`;
    case "imbalance":
      return `imbalance:${s.team}`;
    case "boundary":
      return `boundary:${s.node}`;
    case "attention":
      return `attention:${s.member}:${s.line}`;
    case "idle-members":
      return `idle-members:${s.members.join(",")}`;
    case "stuck-ask":
      return `stuck-ask:${s.node}:${s.deadlock ? "deadlock" : "slow"}`;
  }
}

/** 지금 리드가 판단해야 할 조직 상황. mshr는 판단하지 않고 사실만 모은다. */
export function orgSignals(state: GraphState, members: Members, touched: TouchedRecord[] = [], now = Date.now()): Signal[] {
  const graph = state.graph;
  if (!graph) return [];
  const signals: Signal[] = [];
  const ready = [...state.nodes].filter(([, ns]) => ns.status === "ready").map(([id]) => id);

  const unassigned = ready.filter((id) => routeOf(graph, graph.nodes[id]!).kind === "lead");
  if (unassigned.length > 0) signals.push({ kind: "unassigned", nodes: unassigned });

  const live = Object.entries(members).filter(([, m]) => alive(m));
  const byTeam = new Map<string, string[]>();
  for (const id of ready) {
    const r = routeOf(graph, graph.nodes[id]!);
    if (r.kind === "team") byTeam.set(r.team, [...(byTeam.get(r.team) ?? []), id]);
  }
  // 팀 없이 역할만 정한 노드 (여러 팀에 걸친 일, 리뷰, 질문): 그 역할을 가진 멤버가 아무도 없으면 알린다
  const roleNodes = ready.filter((id) => routeOf(graph, graph.nodes[id]!).kind === "role");
  const orphanRole = roleNodes.filter((id) => !live.some(([n, m]) => canTake(graph, graph.nodes[id]!, { name: n, ...m })));
  if (orphanRole.length > 0) {
    const role = graph.nodes[orphanRole[0]!]!.role;
    signals.push({ kind: "no-members", nodes: orphanRole, ...(role ? { role } : {}) });
  }
  for (const [team, nodes] of byTeam) {
    const inTeam = live.filter(([, m]) => m.team === team && !m.moveTo);
    const untakeable = nodes.filter((id) => !inTeam.some(([n, m]) => canTake(graph, graph.nodes[id]!, { name: n, ...m })));
    if (untakeable.length > 0) {
      const role = graph.nodes[untakeable[0]!]!.role;
      signals.push({ kind: "no-members", team, nodes: untakeable, ...(role ? { role } : {}) });
      continue;
    }
    const freeHere = inTeam.filter(([n]) => !busyWith(state, n));
    if (nodes.length >= 2 && freeHere.length === 0) {
      // 옮겨 와서 실제로 맡을 수 있는 멤버만 (역할이 맞아야 한다).
      const couldTake = (n: string, m: MemberInfo) => nodes.some((id) => canTake(graph, graph.nodes[id]!, { name: n, ...m, team }));
      const idleElsewhere = live
        .filter(([n, m]) => m.team !== team && !busyWith(state, n) && memberWork(state, m).ready.length === 0 && couldTake(n, m))
        .map(([n]) => n);
      if (idleElsewhere.length > 0) signals.push({ kind: "imbalance", team, waiting: nodes.length, idle: idleElsewhere });
    }
  }

  for (const [name, m] of live) {
    if (m.attention) signals.push({ kind: "attention", member: name, line: m.attention });
    else if (m.state === "starting" && now - Date.parse(m.lastSeen) > STARTING_TOO_LONG_MS) {
      signals.push({ kind: "attention", member: name, line: "has not called msh work for over 2 minutes since it started" });
    }
  }

  // 팀 일이 끝나 할 일이 없는 멤버 (다른 곳에 남은 일이 있을 때만: 옮기거나 내리면 된다)
  const anyOpen = [...state.nodes].some(([id, ns]) => graph.nodes[id]?.agent !== undefined && !isTerminal(ns.status));
  if (anyOpen) {
    const idle = live
      .filter(([n, m]) => m.state !== "starting" && !busyWith(state, n) && memberWork(state, m).open.length === 0)
      .map(([n]) => n);
    if (idle.length > 0) signals.push({ kind: "idle-members", members: idle });
  }

  signals.push(...stuckAsks(state, live, now));

  for (const t of touched) {
    if (t.outside.length > 0) signals.push({ kind: "boundary", node: t.node, team: t.team, files: t.outside });
  }
  return signals;
}

/**
 * 오래 아무도 안 가져간 질문. 역할을 가진 멤버가 아예 없으면 no-members가 알리므로 여기서는 뺀다.
 * 답할 멤버가 모두 자기 질문의 답을 기다리면(묻고 기다리는 동안 자기 노드를 쥐고 있다) 교착이다.
 */
function stuckAsks(state: GraphState, live: [string, MemberInfo][], now: number): Signal[] {
  const graph = state.graph!;
  const out: Signal[] = [];
  const waitingAskers = new Set<string>();
  for (const [id, ns] of state.nodes) {
    const node = graph.nodes[id];
    if (node?.askedBy && node.askWaits && !isTerminal(ns.status) && ns.status !== "claimed") waitingAskers.add(node.askedBy);
  }
  for (const [id, ns] of state.nodes) {
    const node = graph.nodes[id];
    if (!node?.askedBy || !node.role || ns.status !== "ready" || !ns.readyAt) continue;
    const age = now - Date.parse(ns.readyAt);
    const answerers = live.filter(([n, m]) => canTake(graph, node, { name: n, ...m })).map(([n]) => n);
    if (answerers.length === 0) continue;
    const deadlock = answerers.every((n) => waitingAskers.has(n) && busyWith(state, n) !== undefined);
    if (!deadlock && age < ASK_STALL_MS) continue;
    out.push({ kind: "stuck-ask", node: id, asker: node.askedBy, role: node.role, waitingSec: Math.round(age / 1000), answerers, deadlock });
  }
  return out;
}

export function describeSignal(s: Signal): string {
  switch (s.kind) {
    case "unassigned":
      return `unassigned nodes ready: ${s.nodes.join(", ")} (do them with msh next, or msh assign <id> --team <t>)`;
    case "no-members":
      return s.team
        ? `team ${s.team} has ready nodes ${s.nodes.join(", ")} but no member${s.role ? ` with role ${s.role}` : ""} (msh members up --team ${s.team}${s.role ? ` --role ${s.role}` : ""}, or msh assign)`
        : `nodes ${s.nodes.join(", ")} need a member with role ${s.role} (from another team, for reviews) and nobody has it (msh members up / msh move --role, or msh assign <id> --lead)`;
    case "imbalance":
      return `team ${s.team} has ${s.waiting} nodes waiting and no free member; idle elsewhere: ${s.idle.join(", ")} (msh move <member> --team ${s.team}, or msh assign)`;
    case "boundary":
      return `node ${s.node} (team ${s.team}) changed files owned by others: ${s.files.map((f) => `${f.file} [${f.owner}]`).join(", ")} (review, or msh assign to the owner)`;
    case "attention":
      return `member ${s.member} needs a person: ${s.line} (answer it in the member's terminal)`;
    case "idle-members":
      return `members with nothing left in their team: ${s.members.join(", ")} (msh move <member> --team <t> to help elsewhere, or msh members down <member>)`;
    case "stuck-ask":
      return s.deadlock
        ? `question ${s.node} from ${s.asker} (role ${s.role}) cannot be answered: everyone with that role (${s.answerers.join(", ")}) is waiting for an answer too (answer it yourself: msh next ${s.node}, then the msh done command it prints)`
        : `question ${s.node} from ${s.asker} (role ${s.role}) has waited ${s.waitingSec}s; ${s.answerers.join(", ")} could answer but are busy (answer it yourself with msh next ${s.node}, or msh members up --role ${s.role})`;
  }
}

// ---- 다른 팀 영역 수정 감지 ----

export interface TouchedRecord {
  node: string;
  team: string;
  files: string[];
  outside: { file: string; owner: string }[];
}

function dirtyFiles(root: string): string[] | null {
  try {
    const list = execFileSync("git", ["ls-files", "-m", "-o", "--exclude-standard"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !f.startsWith(".mshr/"));
    return [...new Set(list)];
  } catch {
    return null; // git 저장소가 아니면 감지하지 않는다
  }
}

const mtime = (root: string, f: string): number | undefined => {
  try {
    return statSync(join(root, f)).mtimeMs;
  } catch {
    return undefined;
  }
};

const snapshotPath = (store: Store, id: string) => join(store.runDir(id), "claim-files.json");

/**
 * claim할 때 이미 바뀌어 있던 파일과 그 수정 시각을 적어 둔다. 끝날 때 이것과 비교하면
 * claim 전에 다른 노드가 바꾼 파일을 이 노드의 변경으로 잘못 세지 않는다.
 */
export function snapshotClaim(store: Store, id: string): void {
  const files = dirtyFiles(store.root);
  if (!files) return;
  const snap = Object.fromEntries(files.map((f) => [f, mtime(store.root, f) ?? 0]));
  writeFileSync(snapshotPath(store, id), JSON.stringify(snap));
}

function changedFiles(store: Store, id: string, sinceMs: number): string[] {
  const files = dirtyFiles(store.root);
  if (!files) return [];
  let snap: Record<string, number> | undefined;
  try {
    snap = JSON.parse(readFileSync(snapshotPath(store, id), "utf8")) as Record<string, number>;
  } catch {
    snap = undefined;
  }
  return files.filter((f) => {
    const t = mtime(store.root, f);
    if (t === undefined) return false;
    // 스냅숏이 있으면 그때 없던 파일이나 그 뒤 수정된 파일만. 없으면 claim 시각(1초 여유)으로 짐작한다.
    return snap ? snap[f] !== t : t >= sinceMs - 1000;
  });
}

/**
 * 팀 노드가 끝날 때, claim 이후 바뀐 파일 중 다른 팀 owns에 속하는 것을 찾는다.
 * 같은 시간에 일하던 다른 팀의 자기 영역 변경은 제외한다 (동시 작업을 오탐하지 않게).
 */
export function detectTouched(
  store: Store,
  state: GraphState,
  id: string,
  claimedAt: string,
  /** 정확히 아는 변경 파일 (worktree에서 일한 멤버). 주어지면 추정하지 않는다. */
  known?: string[],
): TouchedRecord | null {
  const graph = state.graph;
  const node = graph?.nodes[id];
  if (!graph || !node?.team || !graph.teams) return null;
  const files = known ?? changedFiles(store, id, Date.parse(claimedAt));
  const owners = Object.entries(graph.teams).map(([name, t]) => ({ name, match: picomatch(t.owns ?? [], { dot: true }) }));
  const activeTeams = new Set<string>();
  for (const [nid, ns] of state.nodes) {
    const other = graph.nodes[nid];
    if (!other?.team || other.team === node.team) continue;
    const overlapped =
      ns.status === "claimed" || ns.status === "running" || (ns.finishedAt !== undefined && ns.finishedAt >= claimedAt);
    if (overlapped) activeTeams.add(other.team);
  }
  const outside: { file: string; owner: string }[] = [];
  for (const file of files) {
    const owner = owners.find((o) => o.match(file))?.name;
    // 추정할 때는 같은 시간에 일하던 팀의 자기 영역 변경일 수 있어 뺀다. 정확히 알면 다 알린다.
    if (owner && owner !== node.team && (known || !activeTeams.has(owner))) outside.push({ file, owner });
  }
  return { node: id, team: node.team, files, outside };
}

/** 살아 있는 멤버가 작업 중이거나 곧 일을 시작할 상태인가 (msh wait가 아직 기다려야 하는가). */
export function membersActive(state: GraphState, members: Members): boolean {
  for (const [name, m] of Object.entries(members)) {
    if (!alive(m)) continue;
    if (busyWith(state, name)) return true;
    if (memberWork(state, m).ready.length > 0) return true; // 곧 가져가거나 깨워질 것
  }
  return false;
}

// ---- 작업 공간 분리 ----

/** 이 팀 멤버의 작업 공간 방식. */
export function isolationOf(graph: GraphSpec, team: string): "shared" | "worktree" {
  return graph.teams?.[team]?.isolation ?? graph.org?.isolation ?? "shared";
}

/** worktree에 링크해 함께 쓸 경로. */
export function sharePaths(graph: GraphSpec): string[] {
  return graph.org?.share ?? ["node_modules"];
}
