import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal, transition } from "./assign.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import { patchGraph, type PatchResult } from "./patch.js";
import type { GraphSpec, PatchOp } from "./types.js";
import { ensureWorktree, isolationOf, retireWorktree, sharePaths, worktreePath } from "./worktree.js";

/**
 * 멤버 세션: 이 모듈이 멤버 세션의 주인이다. 만들기(등록, 띄우기), 찾기(호출자의 세션), 바꾸기(팀 이동, 터미널 기록),
 * 끝내기(멈추기, 같은 이름 재등록)와 그 세션의 worktree는 모두 여기서 한다. 다른 모듈과 CLI는 이 API만 쓴다
 * (CLI는 터미널을 띄우고 닫는 일만 콜백으로 맡는다).
 *
 * 규칙: 세션은 이름이 아니라 session id로 가리킨다. 호출자가 세션 id를 주면 그 세션이 지금 등록돼 있어야 하고,
 * 주지 않으면 새 세션을 등록할 때뿐이다 (이미 살아 있는 같은 이름이 있으면 거절). 이름은 보여 주는 용도다.
 */
export interface MemberInfo {
  /** 이 세션의 고유 id. 등록할 때 이 모듈이 발급한다. 같은 이름을 다시 써도 새 세션은 새 id를 받는다. */
  session: string;
  /**
   * 이 세션이 일하는 곳: 자기 worktree, 또는 본 트리(shared). 등록할 때 팀의 격리 방식으로 정해지고 세션 동안 바뀌지 않는다
   * (터미널의 작업 디렉터리와 시작 지침이 이것을 따른다). 배정의 작업 공간은 팀의 지금 설정이 아니라 이 값에서 나온다.
   */
  workspace: "worktree" | "shared";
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
}

export type Members = Record<string, MemberInfo>;

/** 세션 하나를 가리키는 값: 이름(보여 주기)과 session id(식별). */
export interface SessionRef {
  name: string;
  session: string;
}

/** 명령을 부른 쪽: 멤버 이름과, 있으면 그 터미널의 세션 id (msh가 띄운 터미널은 MSHR_SESSION). */
export interface Caller {
  name: string;
  session?: string;
}

export const DEFAULT_MAX_MEMBERS = 8;
export const DEFAULT_MAX_PER_TEAM = 4;

const file = (store: Store) => join(store.dir, "members.json");

/**
 * 등록부를 읽는다 (읽기 전용). 세션 id가 없는 예전 기록은 이관하지 않고 거절한다: 세션이 없으면 리드의 배정과
 * 같은 주인으로 보일 수 있다.
 */
export function loadMembers(store: Store): Members {
  if (!existsSync(file(store))) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file(store), "utf8"));
  } catch {
    return {};
  }
  const members = (raw && typeof raw === "object" ? raw : {}) as Members;
  for (const [name, m] of Object.entries(members)) {
    if (typeof m?.session !== "string" || m.session === "" || (m.workspace !== "worktree" && m.workspace !== "shared")) {
      throw new Error(
        `.mshr/members.json was written by an older msh (member ${name} has no session id). Close those members' terminals, delete .mshr/members.json and start them again.`,
      );
    }
  }
  return members;
}

/**
 * 등록부를 고친다. 모든 쓰기는 이 함수로: 그래프 잠금 안에서 최신 파일과 지금 상태를 읽고, fn이 고친 것을 저장한다.
 * 이 모듈 밖에서는 쓰지 않는다 (core의 맞추기와 테스트만).
 */
export function editMembers<T>(store: Store, fn: (members: Members, state: GraphState) => T): T {
  return store.withLock(() => {
    const members = loadMembers(store);
    const out = fn(members, deriveState(store.events()));
    const tmp = `${file(store)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(members, null, 2) + "\n");
    renameSync(tmp, file(store));
    return out;
  });
}

function newMember(graph: GraphSpec, fields: Omit<MemberInfo, "session" | "lastSeen" | "state" | "workspace"> & Partial<Pick<MemberInfo, "state">>): MemberInfo {
  return { state: "idle", ...fields, workspace: isolationOf(graph, fields.team), session: randomUUID(), lastSeen: new Date().toISOString() };
}

/**
 * 세션을 다른 팀으로 옮길 수 있는가. 세션의 작업 공간은 바뀌지 않으므로(열린 터미널이 그 자리에서 일한다),
 * 격리 방식이 다른 팀으로는 옮기지 않는다: 멈추고 그 팀에 새로 띄운다.
 */
export function checkMove(graph: GraphSpec, name: string, m: MemberInfo, team: string): void {
  const want = isolationOf(graph, team);
  if (want !== m.workspace) {
    throw new Error(
      `${name} works ${m.workspace === "worktree" ? "in its own worktree" : "in the main tree"}, but team ${team} works ${want === "worktree" ? "in worktrees" : "in the main tree"}. ` +
        `Its open terminal cannot switch: stop it (msh members down ${name}) and start a member in ${team} instead.`,
    );
  }
}

/** 테스트용: 멤버 정보를 고치거나, 없으면 새 세션으로 등록한다. session은 바꾸지 않는다. */
export function updateMember(store: Store, name: string, patch: Partial<Omit<MemberInfo, "session">>): MemberInfo {
  return editMembers(store, (members, state) => {
    const prev = members[name];
    if (!prev && (!patch.team || !patch.roles)) throw new Error(`unknown member ${name}: give --team and --role`);
    const next: MemberInfo = prev
      ? { ...prev, ...patch, session: prev.session, lastSeen: new Date().toISOString() }
      : { ...newMember(state.graph ?? { version: 1, nodes: {} }, { ...patch, team: patch.team!, roles: patch.roles! }), ...(patch.workspace ? { workspace: patch.workspace } : {}) };
    members[name] = next;
    return next;
  });
}

/** 그 세션이 지금 살아 있는 등록인가 (같은 이름의 다른 세션이면 아니다). 맞으면 그 정보. */
export function currentSession(members: Members, ref: { name: string; session?: string }): MemberInfo | undefined {
  const m = members[ref.name];
  return m && typeof ref.session === "string" && m.session === ref.session && m.state !== "dead" ? m : undefined;
}

export const alive = (m: MemberInfo) => m.state !== "dead";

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

/** 그 세션의 worktree 경로. 세션 id에서만 나온다 (따로 기록하지 않는다). */
export function memberWorktree(store: Store, ref: SessionRef): string {
  return worktreePath(store.root, store.graph, { member: ref.name, session: ref.session });
}

/** 세션이 worktree에서 일하면 그 worktree를 만들어 두고 경로를 돌려준다. 아니면 undefined (본 트리에서 일한다). */
export function memberWorkspace(store: Store, graph: GraphSpec, ref: SessionRef, info: MemberInfo): string | undefined {
  if (info.workspace !== "worktree") return undefined;
  return ensureWorktree(store, { member: ref.name, session: ref.session }, sharePaths(graph));
}

/** 정리하지 못한 worktree (보존에 실패해 남겨 둔 것). 정리가 끝날 때까지 여기 남아, 다음 msh members down이 다시 시도한다. */
export interface KeptWorktree {
  name: string;
  session: string;
  path: string;
  error: string;
}
const keptFile = (store: Store) => join(store.dir, "kept-worktrees.json");

/** 정리하지 못하고 남겨 둔 worktree 목록 (읽기 전용). */
export function keptWorktrees(store: Store): KeptWorktree[] {
  try {
    return JSON.parse(readFileSync(keptFile(store), "utf8")) as KeptWorktree[];
  } catch {
    return [];
  }
}

function editKept(store: Store, fn: (list: KeptWorktree[]) => KeptWorktree[]): void {
  store.withLock(() => {
    const next = fn(keptWorktrees(store));
    const tmp = `${keptFile(store)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    renameSync(tmp, keptFile(store));
  });
}

const keptHint = (k: KeptWorktree) =>
  `${k.name}: kept the worktree ${k.path}: could not save its unapplied work (${k.error}). Fix that (for example a stale index.lock) and run msh members down again; it retries kept worktrees.`;

/**
 * 끝난 세션의 worktree를 치운다 (반영되지 않은 작업은 preserveWork가 refs/mshr/kept/에 남긴다).
 * 남기지 못하면 worktree를 그대로 두고 목록(kept-worktrees.json)에 적어 다음 정리에서 다시 시도하게 하고, 그 안내를 돌려준다.
 */
function retireSession(store: Store, ref: SessionRef, share?: string[]): string | undefined {
  const path = memberWorktree(store, ref);
  try {
    retireWorktree(store, path, share);
    return undefined;
  } catch (e) {
    const k = { name: ref.name, session: ref.session, path, error: (e as Error).message.replace(/^kept the worktree [^:]*: /, "") };
    editKept(store, (list) => [...list.filter((x) => x.session !== ref.session), k]);
    return keptHint(k);
  }
}

/** 남겨 둔 worktree들을 다시 정리해 본다. 아직 안 되는 것의 안내를 돌려준다. */
function retryKeptOnly(store: Store, list: KeptWorktree[], share?: string[]): string[] {
  const done = new Set<string>();
  const still: string[] = [];
  for (const k of list) {
    try {
      retireWorktree(store, k.path, share);
      done.add(k.session);
    } catch {
      still.push(keptHint(k));
    }
  }
  if (done.size > 0) editKept(store, (list) => list.filter((x) => !done.has(x.session)));
  return still;
}

const shareOf = (store: Store) => {
  const g = deriveState(store.events()).graph;
  return g ? sharePaths(g) : undefined;
};

/**
 * msh work의 등록: 호출자의 세션을 찾거나 새로 등록한다. 확인과 기록은 한 잠금 안에서.
 *   - 세션 id를 주면: 그 세션이 지금 등록돼 있어야 한다 (아니면 아무것도 바꾸지 않고 거절). 그 뒤에만 팀·역할을 바꾼다.
 *   - 주지 않으면: 새 세션을 등록한다. 살아 있는 같은 이름이 있으면 거절한다. 죽은 같은 이름은 바꾸고 그 worktree를 치운다.
 */
export function joinSession(store: Store, caller: Caller, reg: { team?: string; roles?: string[] }): { ref: SessionRef; info: MemberInfo; warnings: string[] } {
  const { ref, info, replaced } = editMembers(store, (members, state) => {
    const graph = state.graph;
    if (!graph) throw new Error("no graph");
    const name = caller.name;
    if (caller.session !== undefined) {
      const cur = currentSession(members, caller);
      if (!cur) throw new Refusal("not-yours", `this terminal belongs to an earlier session of ${name}, which was stopped or replaced. Nothing was changed; stop here.`);
      if (reg.team && reg.team !== cur.team) {
        checkMove(graph, name, cur, reg.team);
        checkHire(graph, members, reg.team, 1, name);
      }
      Object.assign(cur, { ...(reg.team ? { team: reg.team } : {}), ...(reg.roles?.length ? { roles: reg.roles } : {}), state: "idle", lastSeen: new Date().toISOString() });
      return { ref: { name, session: cur.session }, info: structuredClone(cur), replaced: undefined };
    }
    const prev = members[name];
    if (prev && alive(prev)) {
      throw new Refusal(
        "not-yours",
        `member ${name} is already registered by another session. Pass the --session printed by your earlier msh work, or stop it first (msh members down ${name}).`,
      );
    }
    if (!reg.team || !reg.roles?.length) throw new Error(`new member ${name}: give --team <team> --role <role>`);
    checkHire(graph, members, reg.team, 1, name);
    const next = newMember(graph, { team: reg.team, roles: reg.roles });
    members[name] = next;
    if (prev) transition(store, { type: "revoke", session: prev.session, reason: `member ${name} was registered again` });
    return { ref: { name, session: next.session }, info: structuredClone(next), replaced: prev ? { name, session: prev.session } : undefined };
  });
  const left = replaced ? retireSession(store, replaced, shareOf(store)) : undefined;
  return { ref, info, warnings: left ? [left] : [] };
}

/** msh work가 기다리다 빈손으로 돌아갈 때: 그 세션이 아직 등록돼 있으면 idle로. */
export function markIdle(store: Store, ref: SessionRef): void {
  editMembers(store, (members) => {
    const cur = currentSession(members, ref);
    if (cur) cur.state = "idle";
  });
}

export interface StartOptions {
  team: string;
  roles: string[];
  count: number;
  /** 다시 불러올 수 있는 터미널 어댑터 이름. */
  term: string;
  group: string;
}

/** 터미널을 띄우고 닫는 일. 세션 기록과 순서는 이 모듈이 정한다. */
export interface TerminalOps {
  /** 세션 하나를 띄우고 터미널 target을 돌려준다. worktree가 있으면 그 안에서. 환경에 MSHR_SESSION을 넣어야 한다. */
  spawn(who: SessionRef & { worktree?: string }): string;
  close(target: string): void;
}

/**
 * msh members up: 세션을 먼저 기록(예약)하고, worktree를 만든 뒤, 터미널을 띄운다.
 * 세션 id는 띄운 터미널만 받으므로, 등록과 worktree가 끝나기 전에 그 세션으로 배정받을 길이 없다.
 * 띄우지 못하면 예약을 되돌리고 worktree를 치운다.
 */
export function startSessions(store: Store, opts: StartOptions, terminal: TerminalOps): { started: SessionRef[]; warnings: string[] } {
  const { graph, reserved, replaced } = editMembers(store, (members, state) => {
    if (!state.graph) throw new Error("no graph. run msh plan first");
    checkHire(state.graph, members, opts.team, opts.count);
    const reserved: SessionRef[] = [];
    const replaced: SessionRef[] = [];
    for (let i = 1; reserved.length < opts.count; i++) {
      // 역할이 하나면 이름에 넣고, 여럿이면 팀과 번호만 쓴다 (이름이 역할 전부처럼 보이지 않게).
      const name = opts.roles.length === 1 ? `${opts.team}-${opts.roles[0]}-${i}` : `${opts.team}-${i}`;
      const prev = members[name];
      if (prev && alive(prev)) continue;
      if (prev) {
        replaced.push({ name, session: prev.session });
        transition(store, { type: "revoke", session: prev.session, reason: `member ${name} was started again` });
      }
      const m = newMember(state.graph, { team: opts.team, roles: opts.roles, state: "starting", term: opts.term, group: opts.group });
      members[name] = m;
      reserved.push({ name, session: m.session });
    }
    return { graph: state.graph, reserved, replaced };
  });
  const warnings: string[] = [];
  const note = (w: string | undefined) => void (w && warnings.push(w));
  for (const r of replaced) note(retireSession(store, r, sharePaths(graph)));
  const started: SessionRef[] = [];
  const undo = (refs: SessionRef[]) => {
    editMembers(store, (members) => {
      for (const r of refs) if (currentSession(members, r)) delete members[r.name];
    });
    for (const r of refs) note(retireSession(store, r, sharePaths(graph)));
  };
  const failed = (e: unknown) => (warnings.length > 0 ? new Error(`${(e as Error).message}\n${warnings.join("\n")}`) : e);
  for (const who of reserved) {
    let target: string;
    try {
      const worktree = isolationOf(graph, opts.team) === "worktree" ? ensureWorktree(store, { member: who.name, session: who.session }, sharePaths(graph)) : undefined;
      target = terminal.spawn({ ...who, ...(worktree ? { worktree } : {}) });
    } catch (e) {
      undo(reserved.filter((r) => !started.includes(r)));
      throw failed(e);
    }
    // 예약한 그 세션일 때만 기록한다 (그 사이 멈췄으면 띄운 터미널을 닫고 치운다).
    const kept = editMembers(store, (members) => {
      const cur = currentSession(members, who);
      if (cur) cur.target = target;
      return cur !== undefined;
    });
    if (!kept) {
      terminal.close(target);
      note(retireSession(store, who, sharePaths(graph)));
      undo(reserved.filter((r) => r !== who && !started.includes(r)));
      throw failed(new Error(`member ${who.name} was stopped while starting`));
    }
    started.push(who);
  }
  return { started, warnings };
}

/**
 * msh members down: 한 잠금 안에서 세션을 지우고 그 세션들의 배정을 거둔 뒤, 터미널을 닫고 worktree를 치운다
 * (배정이 살아 있는 동안 그 worktree를 지우지 않는다).
 */
export function stopSessions(
  store: Store,
  sel: { team?: string; names: string[] },
  close: (m: MemberInfo) => void,
): { stopped: string[]; released: string[]; warnings: string[] } {
  const { stopped, released } = editMembers(store, (members) => {
    const stopped: [string, MemberInfo][] = [];
    for (const [name, m] of Object.entries(members)) {
      if (sel.names.length > 0 ? !sel.names.includes(name) : sel.team ? m.team !== sel.team : false) continue;
      stopped.push([name, m]);
      delete members[name];
    }
    const released = stopped.flatMap(([, m]) =>
      transition(store, { type: "revoke", session: m.session, reason: "members stopped" }).flatMap((e) => (e.type === "release" ? e.ids : [])),
    );
    return { stopped, released };
  });
  const share = shareOf(store);
  const warnings: string[] = [];
  for (const [name, m] of stopped) {
    if (m.term && m.target && alive(m)) {
      try {
        close(m);
      } catch {
        // 이미 없음
      }
    }
    // 이번에 실패한 것은 retireSession이 목록에 적는다. 그 전에 남겨 뒀던 것은 여기서 다시 시도한다.
    const left = retireSession(store, { name, session: m.session }, share);
    if (left) warnings.push(left);
  }
  const fresh = new Set(stopped.map(([, m]) => m.session));
  const earlier = keptWorktrees(store).filter((k) => !fresh.has(k.session));
  if (earlier.length > 0) warnings.push(...retryKeptOnly(store, earlier, share));
  return { stopped: stopped.map(([n]) => n), released, warnings };
}

/** msh move: 지금 세션을 다른 팀으로. 그 세션이 쥔 노드가 있으면 끝낸 뒤 옮긴다. 확인과 기록은 한 잠금 안에서. */
export function moveSession(store: Store, name: string, team: string, roles?: string[]): { deferred: boolean } {
  return editMembers(store, (members, state) => {
    if (!state.graph) throw new Error("no graph");
    const m = members[name];
    if (!m || !alive(m)) throw new Error(`no such member: ${name}`);
    checkMove(state.graph, name, m, team);
    checkHire(state.graph, members, team, 1, name);
    if (heldBy(state, m)) {
      Object.assign(m, { moveTo: team, ...(roles ? { roles } : {}) });
      return { deferred: true };
    }
    Object.assign(m, { team, ...(roles ? { roles } : {}) });
    delete m.moveTo;
    return { deferred: false };
  });
}

const liveIn = (members: Members, team: string) =>
  Object.entries(members)
    .filter(([, m]) => alive(m) && (m.team === team || m.moveTo === team))
    .map(([n]) => n);

/**
 * msh team merge <from> --into <to>: from의 owns를 to에 더하고, from의 노드를 to로 배정(진행 중 배정은 유지)하고,
 * from의 세션들을 to로 옮기고, from을 지운다. 검사(팀, 인원, 격리 방식), 그래프 수정, 세션 이동을 한 잠금 안에서 한다
 * (그 사이 from에 등록된 세션이 검사 없이 옮겨지지 않게). 세션 하나의 이동과 같은 규칙(checkMove)을 쓴다.
 */
export function mergeTeams(store: Store, from: string, into: string): { nodes: number; moved: string[]; result: PatchResult } {
  return editMembers(store, (members, state) => {
    const graph = state.graph;
    if (!graph) throw new Error("no graph");
    const teams = graph.teams ?? {};
    if (from === into) throw new Error("cannot merge a team into itself");
    if (!teams[from]) throw new Error(`unknown team: ${from}`);
    if (!teams[into]) throw new Error(`unknown team: ${into}`);
    const moving = liveIn(members, from);
    for (const name of moving) checkMove(graph, name, members[name]!, into);
    const total = moving.length + liveIn(members, into).length;
    const perTeam = graph.org?.maxPerTeam ?? DEFAULT_MAX_PER_TEAM;
    if (total > perTeam) {
      throw new Error(`team ${into} would have ${total} members, over org.maxPerTeam ${perTeam}: stop some first (msh members down <m>) or raise org.maxPerTeam`);
    }
    const owns = [...new Set([...(teams[into]!.owns ?? []), ...(teams[from]!.owns ?? [])])];
    const assigns: PatchOp[] = Object.entries(graph.nodes)
      .filter(([, n]) => n.team === from)
      .map(([id]) => ({ op: "assign", id, team: into, keepClaim: true }));
    // 배정을 먼저 옮긴다: 팀을 지우는 연산은 그 팀 노드의 team과 role을 지운다. 판(rev)은 이 잠금에서 읽은 그대로여야 한다.
    const result = patchGraph(store, [...assigns, { op: "team", name: into, team: { ...teams[into]!, owns } }, { op: "team", name: from, team: null }], { rev: state.rev });
    const moved: string[] = [];
    for (const [name, m] of Object.entries(members)) {
      if (!alive(m)) continue;
      if (m.team === from) {
        m.team = into;
        moved.push(name);
      }
      if (m.moveTo === from) m.moveTo = into;
    }
    return { nodes: assigns.length, moved, result };
  });
}

/** msh team rm: 살아 있는 세션이 있는 팀은 지우지 않는다 (맡을 노드 없이 남는다). 검사와 그래프 수정을 한 잠금 안에서. */
export function removeTeam(store: Store, team: string): PatchResult {
  return editMembers(store, (members, state) => {
    const left = liveIn(members, team);
    if (left.length > 0) {
      throw new Error(
        `team ${team} still has members: ${left.join(", ")}. merge it (msh team merge ${team} --into <t>), move them (msh move <m> --team <t>), or stop them (msh members down --team ${team}) first`,
      );
    }
    return patchGraph(store, [{ op: "team", name: team, team: null }], { rev: state.rev });
  });
}

/** 그 세션이 쥔 노드 (같은 이름의 다른 세션 배정은 세지 않는다). */
export function heldBy(state: GraphState, m: { session: string }): string | undefined {
  return [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimSession === m.session)?.[0];
}
