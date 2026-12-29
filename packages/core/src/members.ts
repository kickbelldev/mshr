import { awaitsAnswer } from "./message-log.js";
import { mshCommand } from "./commands.js";
import { transition } from "./assign.js";
import { startedFor } from "./client.js";
import { alive, canMove, editMembers, heldBy, loadMembers, type MemberInfo, type Members } from "./session.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import { canTake, routeOf } from "./runners.js";
import { deriveState, isTerminal, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { SessionStatus, TerminalAdapter } from "./terminal.js";
import type { GraphSpec } from "./types.js";

/** 멤버가 지금 맡을 수 있는 준비된 노드, 그리고 팀에 아직 안 끝난 노드. */
export function memberWork(state: GraphState, m: { name: string; team: string; roles: string[] }): { ready: string[]; open: string[] } {
  const graph = state.graph;
  const ready: string[] = [];
  const open: string[] = [];
  if (!graph) return { ready, open };
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!canTake(graph, node, m)) continue;
    const s = state.nodes.get(id)?.status ?? "pending";
    if (s === "ready" && !awaitsAnswer(state, id)) ready.push(id);
    if (!isTerminal(s)) open.push(id);
  }
  return { ready, open };
}


/**
 * 멤버의 지금 상태. 무엇을 쥐고 있는지는 이벤트(claim)에서만 나온다: 쥔 노드가 있으면 busy,
 * 없으면 members.json의 세션 상태 (busy로 남아 있어도 쥔 것이 없으면 idle).
 * 사람에게 보이는 표와 JSON 출력이 모두 이것을 쓴다.
 */
export function memberStatus(state: GraphState, name: string, m: MemberInfo): { state: MemberInfo["state"]; task?: string } {
  const task = heldBy(state, m);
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

export function nudgeText(name: string, graph?: string): string {
  return `[msh] Work is ready for you. Run: ${mshCommand("work", graph)} --as ${name}`;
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
        if (!alive(m) || !m.moveTo || heldBy(state, m)) continue;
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
    if (heldBy(state, m)) continue;
    if (m.state === "starting") continue;
    if (reported.get(name)?.state === "working") continue; // 턴 중에 보낸 글은 끼어들거나 큐에 쌓인다
    if (memberWork(state, { name, ...m }).ready.length === 0) continue;
    if (now - Date.parse(m.lastSeen) < NUDGE_AFTER_MS) continue;
    if (m.state === "nudged" && m.nudgedAt && now - Date.parse(m.nudgedAt) < RENUDGE_MS) continue;
    adapters[m.term]!.send(m.target, nudgeText(name, store.graph ?? ""));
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
  | { kind: "stuck-ask"; node: string; asker: string; role: string; waitingSec: number; answerers: string[]; deadlock: boolean }
  /**
   * 클라이언트 서브에이전트에게 넘긴 배정이 오래 끝나지 않음. 서브에이전트가 살아 있는지는 클라이언트만 알아서,
   * msh는 멈췄다고 판정하지 않고 쥔 시간만 알린다. level은 알림 차수 (쥔 시간이 두 배가 될 때마다 1씩 오른다).
   */
  | { kind: "long-claim"; node: string; client: string; startedAs?: string; claimedAt: string; heldSec: number; level: number };

/** 질문이 이만큼 준비된 채로 남으면 리드에게 알린다. */
export const ASK_STALL_MS = 60_000;

/** 클라이언트 서브에이전트가 노드를 이만큼 쥐고 있으면 리드에게 알린다. 그 뒤로는 쥔 시간이 두 배가 될 때마다 다시 알린다. */
export const LONG_CLAIM_MS = 10 * 60_000;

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
    case "long-claim":
      return `long-claim:${s.node}:${s.claimedAt}:${s.level}`;
  }
}

/** 지금 리드가 판단해야 할 조직 상황. mshr는 판단하지 않고 사실만 모은다. */
export function orgSignals(state: GraphState, members: Members, touched: TouchedRecord[] = [], now = Date.now()): Signal[] {
  const graph = state.graph;
  if (!graph) return [];
  const signals: Signal[] = [];
  const ready = [...state.nodes].filter(([, ns]) => ns.status === "ready").map(([id]) => id).filter((id) => !awaitsAnswer(state, id));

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
    const freeHere = inTeam.filter(([, m]) => !heldBy(state, m));
    if (nodes.length >= 2 && freeHere.length === 0) {
      // 옮겨 와서 실제로 맡을 수 있는 멤버만 (역할이 맞아야 한다).
      const couldTake = (n: string, m: MemberInfo) => nodes.some((id) => canTake(graph, graph.nodes[id]!, { name: n, ...m, team }));
      const idleElsewhere = live
        .filter(([n, m]) =>
          m.team !== team && !heldBy(state, m) && memberWork(state, { name: n, ...m }).ready.length === 0 &&
          couldTake(n, m) && canMove(graph, members, n, m, team),
        )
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
      .filter(([n, m]) => m.state !== "starting" && !heldBy(state, m) && memberWork(state, { name: n, ...m }).open.length === 0)
      .map(([n]) => n);
    if (idle.length > 0) signals.push({ kind: "idle-members", members: idle });
  }

  signals.push(...stuckAsks(state, live, now), ...longClaims(state, now));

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
    const deadlock = answerers.every((n) => waitingAskers.has(n) && heldBy(state, live.find(([x]) => x === n)![1]) !== undefined);
    if (!deadlock && age < ASK_STALL_MS) continue;
    out.push({ kind: "stuck-ask", node: id, asker: node.askedBy, role: node.role, waitingSec: Math.round(age / 1000), answerers, deadlock });
  }
  return out;
}

/** 오래 끝나지 않은 클라이언트 서브에이전트의 배정. 멤버의 배정은 터미널로 살아 있는지 확인하므로 여기서 보지 않는다. */
function longClaims(state: GraphState, now: number): Signal[] {
  return [...state.nodes].flatMap(([node, ns]): Signal[] => {
    if (ns.status !== "claimed" || !ns.claimClient || !ns.claimedAt) return [];
    // 리드의 답을 기다리는 중이면 오래 걸리는 까닭을 이미 안다.
    if (state.messages.some((m) => m.open && m.forLead && m.from === node)) return [];
    const age = now - Date.parse(ns.claimedAt);
    if (!(age >= LONG_CLAIM_MS)) return [];
    const level = Math.floor(Math.log2(age / LONG_CLAIM_MS));
    return [{ kind: "long-claim", node, client: ns.claimClient, ...(ns.claimStartedAs ? { startedAs: ns.claimStartedAs } : {}), claimedAt: ns.claimedAt, heldSec: Math.floor(age / 1000), level }];
  });
}

export function describeSignal(s: Signal): string {
  const command = mshCommand();
  switch (s.kind) {
    case "unassigned":
      return `unassigned nodes ready: ${s.nodes.join(", ")} (do them with ${command} next, or ${command} assign <id> --team <t>)`;
    case "no-members":
      return s.team
        ? `team ${s.team} has ready nodes ${s.nodes.join(", ")} but no member${s.role ? ` with role ${s.role}` : ""} (${command} members up --team ${s.team}${s.role ? ` --role ${s.role}` : ""}, or ${command} assign)`
        : `nodes ${s.nodes.join(", ")} need a member with role ${s.role} (from another team, for reviews) and nobody has it (${command} members up / ${command} move --role, or ${command} assign <id> --lead)`;
    case "imbalance":
      return `team ${s.team} has ${s.waiting} nodes waiting and no free member; idle elsewhere: ${s.idle.join(", ")} (${command} move <member> --team ${s.team}, or ${command} assign)`;
    case "boundary":
      return `node ${s.node} (team ${s.team}) changed files owned by others: ${s.files.map((f) => `${f.file} [${f.owner}]`).join(", ")} (review, or ${command} assign to the owner)`;
    case "attention":
      return `member ${s.member} needs a person: ${s.line} (answer it in the member's terminal)`;
    case "idle-members":
      return `members with nothing left in their team: ${s.members.join(", ")} (${command} move <member> --team <t> to help elsewhere, or ${command} members down <member>)`;
    case "stuck-ask":
      return s.deadlock
        ? `question ${s.node} from ${s.asker} (role ${s.role}) cannot be answered: everyone with that role (${s.answerers.join(", ")}) is waiting for an answer too (answer it yourself: ${command} next ${s.node}, then the ${command} done command it prints)`
        : `question ${s.node} from ${s.asker} (role ${s.role}) has waited ${s.waitingSec}s; ${s.answerers.join(", ")} could answer but are busy (answer it yourself with ${command} next ${s.node}, or ${command} members up --role ${s.role})`;
    case "long-claim":
      return `node ${s.node} has been held by a ${s.client} subagent${startedFor(s.startedAs)} for ${Math.floor(s.heldSec / 60)}m without a result. Check that subagent: if it is still working, keep waiting; if it ended, finish the node with the done or fail command from its task (with that claim token${s.startedAs ? `; ${command} task ${s.node} shows them` : ""}), or put it back with ${command} release ${s.node}`;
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
    if (heldBy(state, m)) return true;
    if (memberWork(state, { name, ...m }).ready.length > 0) return true; // 곧 가져가거나 깨워질 것
  }
  return false;
}
