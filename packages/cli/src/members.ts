import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import {
  bootPrompt,
  claimAgentNode,
  DEFAULT_MAX_PER_TEAM,
  deriveState,
  describeSignal,
  loadAdapter,
  loadMembers,
  memberWork,
  memberStatus,
  orgSignals,
  isGitRepo,
  isolationOf,
  checkTeamMove,
  joinSession,
  markIdle,
  moveSession,
  moveTeamSessions,
  readNotes,
  reconcileMembers,
  routeOf,
  currentSession,
  signalKey,
  startSessions,
  stopSessions,
  viewTask,
  type Caller,
  type PatchOp,
  type Signal,
  type Store,
  type TerminalAdapter,
  type TimedEvent,
  type TouchedRecord,
} from "@mshr/core";
import { renderTask } from "./render.js";
import cmux from "@mshr/term-cmux";
import herdr from "@mshr/term-herdr";
import orca from "@mshr/term-orca";
import t3code from "@mshr/term-t3code";

/** 함께 배포되는 어댑터. 그 밖의 이름은 @mshr/term-<name> 패키지나 모듈 경로로 불러온다. */
const BUNDLED: Record<string, TerminalAdapter> = { cmux, herdr, orca, t3code };
export async function adapterFor(name: string): Promise<TerminalAdapter> {
  return BUNDLED[name] ?? loadAdapter(name);
}

/** 멤버로 띄울 대화형 에이전트. 첫 메시지(작업 루프 안내)는 $MSHR_BOOT_FILE에 있다. */
export const MEMBER_AGENTS: Record<string, string> = {
  claude: 'claude "$(cat "$MSHR_BOOT_FILE")"',
  codex: 'codex "$(cat "$MSHR_BOOT_FILE")"',
};

export interface CmdResult {
  text: string;
  data: unknown;
}

const adapters: Record<string, TerminalAdapter> = {};

/** 멤버들이 쓰는 터미널 어댑터를 불러온다. 없는 패키지는 건너뛴다. */
export async function memberAdapters(store: Store): Promise<Record<string, TerminalAdapter>> {
  for (const m of Object.values(loadMembers(store))) {
    if (!m.term || adapters[m.term]) continue;
    try {
      adapters[m.term] = await adapterFor(m.term);
    } catch {
      // 어댑터가 없음: 그 멤버는 확인/깨우기 없이 둔다
    }
  }
  return adapters;
}

let last = 0;
/** 터미널을 너무 자주 두드리지 않게 2초 간격으로만 멤버를 맞춘다. */
export function throttledReconcile(store: Store, ads: Record<string, TerminalAdapter>): void {
  // 멤버 안에서 돈 msh는 다른 멤버를 확인하지 않는다. 멤버 에이전트의 샌드박스(Codex 등)는 터미널 앱에 닿지 못해,
  // 모든 멤버가 죽은 것으로 보여 작업이 풀리고 멤버가 지워졌다. 확인은 리드의 msh(wait, org)가 한다.
  if (process.env.MSHR_MEMBER) return;
  if (Date.now() - last < 2000) return;
  last = Date.now();
  try {
    reconcileMembers(store, ads);
  } catch {
    // 멤버 확인 실패는 실행을 막지 않는다
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * msh work: 이 멤버 세션이 맡을 다음 노드를 기다렸다가 claim해서 보여 준다.
 * 세션 찾기와 등록은 core(joinSession)가 한다: 터미널의 세션 id가 지금 세션이 아니면 아무것도 바꾸지 않고 거절된다.
 */
export async function work(store: Store, caller: Caller, reg: { team?: string; roles?: string[] }, timeoutSec: number): Promise<CmdResult> {
  const { ref, info, warnings } = joinSession(store, caller, reg);
  const warn = warnings.length > 0 ? `\n${warnings.join("\n")}` : "";
  // 세션 id 없이 등록한 멤버(msh가 띄우지 않은 터미널)는 다음 호출에 그 id를 넘겨야 같은 세션이다.
  const again = `msh work --as ${ref.name}${process.env.MSHR_SESSION !== ref.session ? ` --session ${ref.session}` : ""}`;
  let me = info;
  const deadline = Date.now() + timeoutSec * 1000;
  const ads = await memberAdapters(store);
  for (;;) {
    throttledReconcile(store, ads);
    me = currentSession(loadMembers(store), ref) ?? me;
    // claim과 함께 자기 worktree를 본 트리의 지금 내용으로 맞춘다 (반영의 시작점은 배정에 기록된다).
    const task = claimAgentNode(store, { member: ref });
    if (task) {
      const where = task.workspace
        ? `\nYou work in your own copy: ${task.workspace} (${task.holding ? "your edits so far are kept" : "now matching the main tree"}). ` +
          "Edit files there only; msh done applies your changes to the main tree. Do not commit." +
          (task.leftover ? `\n(unapplied changes from an earlier task were set aside as commit ${task.leftover.slice(0, 10)})` : "")
        : "";
      const still = task.holding ? `You still hold ${task.id}; finish it with the command below (or msh fail) before you get another task.\n` : "";
      return { text: `${still}${renderTask(task)}${where}${roleNotesText(store, me.roles)}\nthen run: ${again}${warn}`, data: { task, session: ref.session, warnings } };
    }
    const { open } = memberWork(deriveState(store.events()), me);
    if (open.length === 0 || Date.now() >= deadline) {
      markIdle(store, ref);
      const why = open.length === 0 ? `nothing left for you in team ${me.team}` : `no task yet (${open.length} waiting on other steps)`;
      return { text: `${why}. stop here; msh will message you when work is ready (then run: ${again}).${warn}`, data: { task: null, open: open.length, session: ref.session, warnings } };
    }
    await sleep(500);
  }
}

/** 멤버 역할들의 공유 노트. */
export function roleNotesText(store: Store, roles: string[]): string {
  const parts = roles.map((r) => [r, readNotes(store, r)] as const).filter(([, t]) => t);
  if (parts.length === 0) return "";
  return parts.map(([r, t]) => `\nshared notes for role ${r} (follow these):\n${t}`).join("");
}

/** msh task: 노드 설명. token은 core(viewTask)가 정한 대로, 보는 쪽이 지금 그 배정을 쥔 세션일 때만 붙는다. */
export function taskText(store: Store, id: string, viewer?: Caller): CmdResult {
  const { task, status } = viewTask(store, id, viewer);
  return { text: renderTask(task, status), data: { task, status } };
}

export interface UpOptions {
  team: string;
  roles: string[];
  count: number;
  agent: string;
  term: string;
  group: string;
}

/**
 * msh members up: 터미널 어댑터로 대화형 멤버를 띄워 팀에 넣는다.
 * 세션 예약, worktree, 기록 순서는 core(startSessions)가 정하고, 여기서는 터미널을 띄우고 닫는 일만 한다.
 */
export async function membersUp(store: Store, opts: UpOptions): Promise<CmdResult> {
  const adapter = await adapterFor(opts.term);
  if (!isGitRepo(store.root)) {
    const graph = deriveState(store.events()).graph;
    if (graph && isolationOf(graph, opts.team) === "worktree") throw new Error("isolation: worktree needs a git repository");
  }
  const graph = deriveState(store.events()).graph;
  const owns = graph?.teams?.[opts.team]?.owns ?? [];
  const command = MEMBER_AGENTS[opts.agent] ?? opts.agent;
  const term = opts.term.startsWith(".") ? resolve(opts.term) : opts.term; // 다시 불러올 수 있는 이름
  const { started, warnings } = startSessions(store, { team: opts.team, roles: opts.roles, count: opts.count, term, group: opts.group }, {
    spawn: (who) => {
      const bootFile = join(store.runDir(`_member-${who.name}`), "boot.md");
      writeFileSync(bootFile, bootPrompt(who.name, opts.team, opts.roles, owns, who.worktree) + "\n");
      return adapter.spawn({
        group: opts.group,
        name: who.name,
        cwd: who.worktree ?? store.root,
        command,
        env: {
          MSHR_BOOT_FILE: bootFile,
          MSHR_MEMBER: who.name,
          MSHR_SESSION: who.session,
          MSHR_ROOT: store.root,
          ...(store.graph ? { MSHR_GRAPH: store.graph } : {}),
          // 터미널 앱이 새 로그인 셸로 띄우면 리드의 PATH를 물려받지 않는다. 이 msh를 가리키는 shim을 앞에 둔다.
          PATH: `${mshShimDir(store)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        },
      });
    },
    close: (target) => adapter.close(target),
  });
  const names = started.map((s) => s.name);
  const warn = warnings.length > 0 ? `\n${warnings.join("\n")}` : "";
  return { text: `started ${names.join(", ")} in team ${opts.team}. watch: ${adapter.attachHint(opts.group)}${warn}`, data: { members: names, warnings } };
}

/** msh members down: 기록과 정리 순서는 core(stopSessions)가 정한다. 여기서는 터미널을 닫는 일만. */
export async function membersDown(store: Store, opts: { team?: string; names: string[] }): Promise<CmdResult> {
  const ads = await memberAdapters(store);
  const { stopped, released, warnings } = stopSessions(store, opts, (m) => {
    if (m.term && m.target) ads[m.term]?.close(m.target);
  });
  const warn = warnings.length > 0 ? `\n${warnings.join("\n")}` : "";
  return { text: `stopped ${stopped.length} member(s)${released.length ? `; released ${released.join(", ")}` : ""}${warn}`, data: { stopped, warnings } };
}

/** msh move: 멤버를 다른 팀으로. 작업 중이면 그 노드를 끝낸 뒤 옮긴다 (core의 moveSession). */
export function moveMember(store: Store, name: string, team: string, roles?: string[]): CmdResult {
  const { deferred } = moveSession(store, name, team, roles);
  return deferred ? { text: `${name} will move to ${team} after its current node`, data: { deferred } } : { text: `${name} moved to ${team}`, data: { deferred } };
}

const liveIn = (store: Store, team: string) =>
  Object.entries(loadMembers(store))
    .filter(([, m]) => m.state !== "dead" && (m.team === team || m.moveTo === team))
    .map(([n]) => n);

/** msh team rm 안전장치: 살아 있는 멤버가 있는 팀은 지우지 않는다 (멤버가 맡을 노드 없이 남는다). */
export function checkTeamRemovable(store: Store, team: string): void {
  const left = liveIn(store, team);
  if (left.length > 0) {
    throw new Error(
      `team ${team} still has members: ${left.join(", ")}. merge it (msh team merge ${team} --into <t>), move them (msh move <m> --team <t>), or stop them (msh members down --team ${team}) first`,
    );
  }
}

/**
 * msh team merge <from> --into <to>: from의 owns를 to에 더하고, from의 노드를 to로 배정하고, from을 지운다.
 * 멤버는 patch가 성공한 뒤 moveMembersAfterMerge로 옮긴다 (진행 중인 노드도 같이 옮겨 가므로 바로 옮긴다).
 */
export function mergeTeamOps(store: Store, from: string, into: string): PatchOp[] {
  const graph = deriveState(store.events()).graph;
  if (!graph) throw new Error("no graph");
  const teams = graph.teams ?? {};
  if (from === into) throw new Error("cannot merge a team into itself");
  if (!teams[from]) throw new Error(`unknown team: ${from}`);
  if (!teams[into]) throw new Error(`unknown team: ${into}`);
  checkTeamMove(store, graph, from, into);
  const total = liveIn(store, from).length + liveIn(store, into).length;
  const perTeam = graph.org?.maxPerTeam ?? DEFAULT_MAX_PER_TEAM;
  if (total > perTeam) {
    throw new Error(`team ${into} would have ${total} members, over org.maxPerTeam ${perTeam}: stop some first (msh members down <m>) or raise org.maxPerTeam`);
  }
  const owns = [...new Set([...(teams[into]!.owns ?? []), ...(teams[from]!.owns ?? [])])];
  const assigns: PatchOp[] = Object.entries(graph.nodes)
    .filter(([, n]) => n.team === from)
    .map(([id]) => ({ op: "assign", id, team: into, keepClaim: true }));
  // 배정을 먼저 옮긴다: 팀을 지우는 연산은 그 팀 노드의 team과 role을 지운다.
  return [...assigns, { op: "team", name: into, team: { ...teams[into]!, owns } }, { op: "team", name: from, team: null }];
}

export function moveMembersAfterMerge(store: Store, from: string, into: string): string[] {
  return moveTeamSessions(store, from, into);
}

const signalsPath = (store: Store) => join(store.dir, "signals.json");

function touchedSince(events: TimedEvent[]): TouchedRecord[] {
  return events.filter((e): e is TimedEvent & { type: "touched" } => e.type === "touched");
}

/** 리드에게 아직 알리지 않은 신호. 알린 것으로 기록한다. 조건이 사라진 신호는 기록에서 지워 다시 알릴 수 있게 한다. */
const SIGNAL_FORGET_MS = 10 * 60 * 1000;

export function newSignals(store: Store, events: TimedEvent[]): Signal[] {
  const state = deriveState(events);
  const all = orgSignals(state, loadMembers(store), touchedSince(events)).filter(
    // unassigned는 wait가 agent 이유로 알린다. idle-members는 msh org에만 보인다:
    // 기다리는 멤버는 비용이 거의 없고, 옮겨서 도움이 되는 경우는 imbalance가 깨운다.
    (s) => s.kind !== "unassigned" && s.kind !== "idle-members",
  );
  // 알린 신호와 마지막으로 보인 시각. 화면 읽기가 흔들려 잠깐 사라졌다 다시 보이는 신호(사람이 답할 확인 창 등)는
  // 다시 알리지 않는다. 10분 넘게 안 보였을 때만 기록에서 지운다.
  let seen: Record<string, number> = {};
  try {
    if (existsSync(signalsPath(store))) {
      const raw = JSON.parse(readFileSync(signalsPath(store), "utf8")) as unknown;
      seen = Array.isArray(raw) ? Object.fromEntries(raw.map((k) => [String(k), Date.now()])) : (raw as Record<string, number>);
    }
  } catch {
    seen = {};
  }
  const now = Date.now();
  const fresh = all.filter((s) => seen[signalKey(s)] === undefined);
  for (const s of all) seen[signalKey(s)] = now;
  for (const [k, t] of Object.entries(seen)) if (now - t > SIGNAL_FORGET_MS) delete seen[k];
  writeFileSync(signalsPath(store), JSON.stringify(seen));
  return fresh;
}

export function orgView(store: Store): CmdResult {
  const events = store.events();
  const state = deriveState(events);
  const graph = state.graph;
  if (!graph) return { text: "no graph", data: {} };
  const members = loadMembers(store);
  // 표와 JSON이 같은 계산을 쓴다.
  const view = Object.fromEntries(Object.entries(members).map(([n, m]) => [n, { ...m, ...memberStatus(state, n, m) }]));
  const lines: string[] = [];
  const teams = Object.entries(graph.teams ?? {});
  if (teams.length === 0) lines.push("no teams (every agent node goes to the lead or a runner)");
  for (const [name, t] of teams) {
    const nodes = Object.entries(graph.nodes).filter(([, n]) => n.team === name);
    const count = (s: string) => nodes.filter(([id]) => state.nodes.get(id)?.status === s).length;
    lines.push(
      `team ${name}${t.runner ? ` (runner ${t.runner})` : ""}  owns ${(t.owns ?? []).join(" ") || "-"}  ` +
        `nodes: ${nodes.length} (${count("ready")} ready, ${count("claimed")} in progress, ${nodes.filter(([id]) => ["succeeded", "cached"].includes(state.nodes.get(id)?.status ?? "")).length} done)`,
    );
    for (const [mname, m] of Object.entries(view).filter(([, m]) => m.team === name)) {
      const task = m.task;
      lines.push(`  ${mname.padEnd(16)} ${m.roles.join(",").padEnd(16)} ${m.state.padEnd(8)} ${task ? `on ${task}` : ""}${m.moveTo ? ` -> moving to ${m.moveTo}` : ""}${m.attention ? ` [waiting for a person: ${m.attention}]` : ""}`.trimEnd());
    }
  }
  // 아직 끝나지 않은 노드만 센다. 역할만 정한 노드(리뷰, 질문)는 팀 바깥 일로 따로 보여 준다.
  const open = Object.entries(graph.nodes).filter(([id]) => {
    const st = state.nodes.get(id)?.status;
    return st !== undefined && !["succeeded", "cached", "failed", "blocked"].includes(st);
  });
  const roleWork = open.filter(([, n]) => routeOf(graph, n).kind === "role").map(([id, n]) => `${id} (${n.role})`);
  const lead = open.filter(([, n]) => routeOf(graph, n).kind === "lead").map(([id]) => id);
  if (roleWork.length > 0) lines.push(`role work (any team): ${roleWork.join(", ")}`);
  if (lead.length > 0) lines.push(`lead (unassigned): ${lead.join(", ")}`);
  const signals = orgSignals(state, members, touchedSince(events));
  if (signals.length > 0) lines.push("signals:", ...signals.map((s) => `  ! ${describeSignal(s)}`));
  return { text: lines.join("\n"), data: { teams: graph.teams ?? {}, members: view, signals } };
}

/** 지금 실행 중인 msh를 그대로 부르는 shim (.mshr/bin/msh). 멤버 PATH 맨 앞에 둔다. */
export function mshShimDir(store: Store): string {
  const dir = join(store.dir, "bin");
  mkdirSync(dir, { recursive: true });
  const cli = fileURLToPath(new URL("./index.js", import.meta.url));
  const shim = join(dir, "msh");
  writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`);
  chmodSync(shim, 0o755);
  return dir;
}
