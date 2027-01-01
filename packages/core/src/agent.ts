import { settleApproved } from "./approval-files.js";
import { reviewKeyMatches } from "./cache-reuse.js";
import { awaitsAnswer } from "./message-log.js";
import { briefing, closeInbox, type Inbox } from "./talk.js";
import { limitSummary } from "./summary-limit.js";
import { assertPlan } from "./plan.js";
import { mshCommand } from "./commands.js";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { editsAt, skillsAt } from "./explain.js";
import { decide, finishable, held, Refusal, transition } from "./assign.js";
import { hashInputs, hashOutputs, outputsHash, sha256, workFingerprint } from "./hash.js";
import { detectTouched, snapshotClaim } from "./boundary.js";
import { currentSession, loadMembers, memberWorkspace, type Caller, type MemberInfo, type SessionRef } from "./session.js";
import { noteBefore, rewroteField } from "./later-edits.js";
import { addNote } from "./notes.js";
import { canTake, routeOf } from "./runners.js";
import { deriveState, upstreamOf, type GraphState, type StrayWorker, type Upstream } from "./state.js";
import { planOps } from "./planner.js";
import { resultProblem, resultSpec } from "./result-spec.js";
import { upper } from "./upper.js";
import { handOutSkills, taskSkills, type TaskSkill } from "./skills.js";
import type { Store } from "./store.js";
import type { NodeSpec, NodeStatus } from "./types.js";
import { changedBetween, commitWorkspace, dropPlan, installPlan, isolationOf, keptRef, markClean, planApply, preserveWork, sharePaths, syncWorktree } from "./worktree.js";

export interface AgentTask {
  planId?: string;
  id: string;
  /** 사람이 읽는 이름 (NodeSpec.title). */
  title?: string;
  instruction: string;
  /** 직접 의존 노드의 결과 요약. 원문은 msh show <id> --log. */
  upstream: Upstream[];
  /** 이 노드가 남길 결과(JSON)를 글로 쓴 것 (result-spec.ts). 있으면 msh done --result로 넘긴다. */
  result?: string;
  /** msh rerun --note로 받은 피드백. */
  note?: string;
  /** 지난번에 끝낸 뒤 고쳐진 산출물. 이 내용을 지키면서 고친다 (hand-edits.ts). */
  edited?: string[];
  team?: string;
  role?: string;
  /** 팀이 책임지는 파일. */
  owns?: string[];
  /** 시작하기 전에 이 작업에 온 말과, 앞선 작업자가 묻고 받은 답 (talk.ts). */
  messages?: string[];
  /** 이 배정의 token. msh done/fail에 --claim으로 넘긴다 (claim했을 때만). */
  claim?: string;
  /** 멤버 worktree를 맞출 때 버린 지난 작업의 흔적을 남긴 커밋. */
  leftover?: string;
  /** 새로 받은 것이 아니라 이미 쥐고 있던 배정이다 (멤버는 배정을 하나만 쥔다). */
  holding?: true;
  /** 이 배정의 작업 공간 (멤버 worktree). 없으면 본 트리에서 일한다. */
  workspace?: string;
  /** 이 노드를 먼저 맡았다가 배정이 거둬진 서브에이전트. 아직 일하고 있으면 새로 시작하기 전에 멈춰야 한다. */
  earlierWorker?: StrayWorker;
  /** 노드의 model (등급 또는 모델 이름). 클라이언트 커넥터가 서브에이전트 모델로 바꾼다. */
  model?: string;
  /** 노드의 cwd (프로젝트 루트 기준). */
  cwd?: string;
  /** 이 노드에게 준 스킬. */
  skills?: TaskSkill[];
  /** 다른 일과 함께 쓰는 폴더 (upper.ts). */
  shared?: string;
}

export interface ClaimOptions {
  /** 이 노드만. */
  only?: string;
  /**
   * claim하는 멤버 세션 (이름과 등록 때 받은 세션 id). 생략하면 리드(호스트): 팀이 없는 노드만.
   * 팀과 역할은 잠금 안에서 등록 정보를 읽어 쓰고, worktree는 세션 id에서 나온다 (팀이 worktree 격리일 때).
   * 그 세션이 더 이상 등록돼 있지 않으면(멈췄거나 같은 이름의 새 세션으로 바뀌었으면) 아무것도 받지 않고 거절한다.
   */
  member?: SessionRef;
  /** 리드가 이 클라이언트의 서브에이전트에게 넘기려고 쥔다 (client.ts). 멤버 claim과 함께 쓰지 않는다. */
  client?: string;
  /** client와 함께: 그 서브에이전트가 스스로 더 가져가도 되는 작업 수, 또는 스스로 가져가는 배정이면 그 서브에이전트. */
  more?: number;
  worker?: { id: string; startedAs: string };
}

/**
 * 준비된 agent 노드 하나를 claim한다. 없으면 null.
 * 고르기, 작업 설명, 작업 공간 준비, claim 기록을 한 잠금 안에서 같은 상태로 한다. 준비에 실패하면 아무것도 기록하지 않는다.
 *
 * 멤버는 배정을 하나만 쥔다: 이미 쥔 노드가 있으면(그 멤버 이름이나 그 worktree로) 새로 받지 않고 그 배정을 돌려준다.
 * 그래서 쥔 배정이 있는 동안 그 worktree가 다른 배정을 위해 다시 맞춰지는 일은 없다.
 */
export function claimNext(store: Store, opts: ClaimOptions = {}): AgentTask | null {
  const { only, member, client, more, worker } = opts;
  if (member && client) throw new Error("a claim is either a member's or the lead's client's, not both");
  const token = randomUUID();
  return store.withLock(() => {
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return null;
    let reg: MemberInfo | undefined;
    if (member) {
      reg = currentSession(loadMembers(store), member);
      if (!reg) throw new Refusal("not-yours", `member ${member.name} (this session) is no longer registered: it was stopped or replaced. Stop here.`);
      // 멤버 세션은 배정을 하나만 쥔다. 쥔 것이 있으면 새로 받지 않고 그 배정을 돌려준다.
      const mine = [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimSession === member.session);
      if (mine) {
        const task = describeTask(state, mine[0], store);
        return task ? { ...task, claim: mine[1].claimToken!, holding: true, ...(mine[1].claimWorkspace ? { workspace: mine[1].claimWorkspace } : {}) } : null;
      }
    }
    const who = member && reg ? { name: member.name, team: reg.team, roles: reg.roles } : undefined;
    const id = [...state.nodes].find(
      ([nid, ns]) =>
        ns.status === "ready" &&
        !awaitsAnswer(state, nid) &&
        (only === undefined || nid === only) &&
        (who ? canTake(graph, graph.nodes[nid]!, who) : (only !== undefined && client === undefined) || routeOf(graph, graph.nodes[nid]!).kind === "lead"),
    )?.[0];
    if (!id) return null;
    const task = describeTask(state, id, store);
    if (!task) return null;
    // 내놓은 뒤에 사본이 바뀌었을 수 있다. 여기서 막히면 아무것도 기록하지 않는다.
    handOutSkills(store, skillsAt(store, id, graph.nodes[id]!, state.nodes.get(id)?.key));
    // 멤버 worktree(세션 id에서 나온 경로)를 만들어 두고 본 트리의 지금 내용으로 맞춘다. 이 커밋이 done 때 반영의 시작점이다.
    const workspace = member && reg ? memberWorkspace(store, graph, member, reg) : undefined;
    const sync = workspace ? syncWorktree(store, workspace, sharePaths(graph)) : undefined;
    // 같은 폴더에서 일하는 팀 노드: 끝날 때 경계 침범을 가려내려고 지금 바뀌어 있는 파일을 적어 둔다.
    const team = graph.nodes[id]!.team;
    if (!sync && team && graph.teams && isolationOf(graph, team) === "shared") snapshotClaim(store, id);
    noteBefore(store, graph, id);
    for (const e of decide(state, { type: "claim", id, token, ...(member ? { by: member } : {}), ...(client ? { client, more, worker } : {}), ...(sync ? { base: sync.base, workspace } : {}) })) store.append(e);
    return { ...task, claim: token, ...(workspace ? { workspace } : {}), ...(sync?.leftover ? { leftover: sync.leftover } : {}) };
  });
}

/**
 * msh task: 노드 설명과 상태. token은 보는 쪽이 지금 그 배정을 쥔 세션일 때만 붙는다:
 * viewer가 없으면 리드(리드가 쥔 배정), 있으면 그 세션 id가 배정의 세션이고 지금도 등록된 세션일 때.
 * 이름만 같은 다른 세션(멈춘 터미널 등)이나 세션 id 없이 부른 쪽은 token을 보지 못한다.
 */
export function viewTask(store: Store, id: string, viewer?: Caller): { task: AgentTask; status: { status: NodeStatus; claimedBy?: string } } {
  const state = deriveState(store.events());
  const task = describeTask(state, id, store);
  const ns = state.nodes.get(id);
  if (!task || !ns) throw new Error(`not an agent node: ${id}`);
  const mine =
    ns.status === "claimed" &&
    ns.claimToken !== undefined &&
    (viewer === undefined
      ? ns.claimedBy === undefined && ns.claimSession === undefined
      : viewer.session !== undefined && ns.claimSession === viewer.session && currentSession(loadMembers(store), viewer) !== undefined);
  const full = mine ? { ...task, claim: ns.claimToken!, ...(ns.claimWorkspace ? { workspace: ns.claimWorkspace } : {}) } : task;
  return { task: full, status: { status: ns.status, ...(ns.claimedBy ? { claimedBy: ns.claimedBy } : {}) } };
}

/** agent 노드의 작업 내용 (claim 없이). */
export function describeTask(state: GraphState, id: string, store?: Store): AgentTask | null {
  const node = state.graph?.nodes[id];
  if (!node || node.agent === undefined) return null;
  const messages = briefing(state, id);
  const earlierWorker = state.strayWorkers.get(id);
  const shared = store && upper.shared(store)?.dir;
  const edited = store ? editsAt(store, state.graph!, id, state.nodes.get(id)?.key) : [];
  const skills = store ? taskSkills(store, skillsAt(store, id, node, state.nodes.get(id)?.key)) : [];
  {
    return {
      id,
      ...(node.title ? { title: node.title } : {}),
      planId: state.planId,
      instruction: node.agent ?? "",
      note: state.nodes.get(id)?.note,
      ...(edited.length ? { edited } : {}),
      ...(messages.length ? { messages } : {}),
      ...(node.team ? { team: node.team, owns: state.graph?.teams?.[node.team]?.owns ?? [] } : {}),
      ...(node.role ? { role: node.role } : {}),
      ...(resultSpec(node) ? { result: resultSpec(node) } : {}),
      ...(node.model ? { model: node.model } : {}),
      ...(node.cwd ? { cwd: node.cwd } : {}),
      ...(skills.length ? { skills } : {}),
      ...(shared ? { shared } : {}),
      ...(earlierWorker ? { earlierWorker } : {}),
      upstream: upstreamOf(state, id, store && ((dep) => store.outputLog(dep))),
    };
  }
}

/** done/fail에 줄 배정: 받은 token, 또는 리드가 지금 맡아서(takeover) 끝낸다. */
export type Claim = { claim: string; planId?: string } | { takeover: true; planId: string };

/**
 * 호출자가 준 배정을 명시적인 값으로만 읽는다: 문자열 token, 또는 takeover === true.
 * token이 없다는 것(또는 takeover: false)을 인수로 읽지 않는다. 둘 다 아니거나 둘 다면 거절한다.
 */
function claimOf(opts: { claim?: unknown; takeover?: unknown }): { token: string } | { takeover: true } {
  const hasToken = typeof opts.claim === "string" && opts.claim !== "";
  const take = opts.takeover === true;
  if (hasToken === take) throw new Error("give exactly one of a claim token (claim) or takeover: true");
  return hasToken ? { token: opts.claim as string } : { takeover: true };
}

function assignmentState(store: Store, planId?: string): GraphState {
  const events = store.events();
  const state = deriveState(events);
  if (planId !== undefined) assertPlan(state.planId, planId);
  return state;
}

export type CompleteOptions = Claim & {
  summary?: string;
  output?: string;
  /** 구조화된 결과 (JSON). 노드에 result가 선언돼 있으면 필요하다. */
  result?: unknown;
  /** 끝낸 뒤 이어서 할 작업을 찾는다 (next-step.ts의 takeNextStep). */
  next?: boolean;
};

export interface CompleteResult {
  /** 쥔 쪽 작업 공간을 본 트리에 반영하지 못해 노드를 실패로 기록했을 때 그 이유. */
  failed?: string;
  /** 읽지 않은 말이나 답하지 않은 질문이 있어 아직 끝내지 않았다. 알린 것으로 적었으니 다시 done하면 끝난다. */
  unread?: Inbox;
}

/**
 * 쥔 쪽 작업 공간의 커밋 commit을 본 트리에 반영하고 체크포인트를 남긴다. 그래프 잠금 안에서, 배정을 확인한 뒤에 부른다.
 *
 *   1. 지난 시도가 반영 예정(stage)만 남기고 멈췄으면: 기록한 계획을 다시 설치하고 applied.
 *   2. commit이 마지막 체크포인트와 다르면: 계획(planApply) → stage(계획과 함께) → 설치 → applied.
 *
 * 설치는 몇 번을 다시 해도 같으므로 처음 반영과 복구가 같은 길을 쓴다 (worktree.ts).
 * - 계획이 맞지 않으면(패치 충돌, 아무것도 기록 전): { failed }로 알리고, 부른 쪽이 노드를 실패로 기록한다.
 * - stage 뒤 설치가 막히면(본 트리가 계획의 전도 후도 아님): 배정과 stage 기록을 그대로 두고 오류를 던진다.
 *   사람이 안내대로 파일을 되돌린 뒤 같은 msh done을 다시 하면 이어서 설치한다.
 */
function applyWorkspace(store: Store, id: string, token: string, wsPath: string, commit: string, share: string[]): { failed?: string; files: string[] } {
  const now = () => deriveState(store.events()).nodes.get(id)!;
  const blocked = (error: string) =>
    new Error(`could not finish applying ${id} to the main tree: ${error}. Nothing else was recorded and the assignment is kept; run the same ${mshCommand("done")} again once the files are restored.`);
  // 본 트리 잠금 하나 안에서 계획과 설치를 한다 (이름 있는 그래프들도 같은 본 트리에 차례로 쓴다).
  return store.withTreeLock(() => {
    let ns = now();
    if (ns.staged !== undefined && ns.staged !== ns.checkpoint) {
      const plan = ns.stagedPlan!;
      const r = installPlan(store, plan);
      if (!r.ok) throw blocked(r.error);
      transition(store, { type: "applied", id, token, to: ns.staged });
      markClean(store, wsPath, ns.staged);
      dropPlan(store, plan);
      ns = now();
    }
    const from = ns.checkpoint ?? ns.claimBase!;
    if (commit !== from) {
      // 계획의 ref는 배정마다 고유하다 (같은 트리를 만드는 다른 배정의 복구용 ref를 지우지 않게).
      const p = planApply(store, wsPath, from, commit, `${token}/${commit}`);
      if (!p.ok) {
        // 반영하지 못한 커밋은 알리는 지금 붙잡아 둔다 (worktree가 다시 맞춰지거나 지워져도 안내한 커밋이 남게).
        const kept = preserveWork(store, wsPath, share) ?? commit;
        return {
          failed:
            `could not apply ${ns.claimedBy}'s changes to the main tree (${p.files.join(", ")}): ${p.error}. ` +
            `They are kept as commit ${kept.slice(0, 10)} (${keptRef(store.root, wsPath, kept)}); rerun the node to redo it on the current tree.`,
          files: [],
        };
      }
      transition(store, { type: "stage", id, token, to: commit, plan: p.plan });
      const r = installPlan(store, p.plan);
      if (!r.ok) throw blocked(r.error);
      transition(store, { type: "applied", id, token, to: commit });
      markClean(store, wsPath, commit);
      dropPlan(store, p.plan);
    }
    return { files: changedBetween(wsPath, ns.claimBase!, commit) };
  });
}

/** 리드가 노드를 맡고 token을 받는다 (실패한 노드를 고쳐 끝내거나, 쥔 쪽 대신 끝낼 때). */
export function takeover(store: Store, id: string, planId: string): string {
  const token = randomUUID();
  transition(store, { type: "takeover", id, token, planId });
  return token;
}

/** 이 배정으로 지금 노드를 끝낼 수 있는지 (잠금 밖의 빠른 거절과 잠금 안의 판정에 같이 쓴다). 노드 정의. */
export function checkAssignment(state: GraphState, id: string, opts: Claim, verb: "done" | "fail"): NodeSpec {
  const node = state.graph?.nodes[id];
  if (node?.agent === undefined || !state.nodes.has(id)) throw new Refusal("not-agent", `not an agent node: ${id}`);
  const c = claimOf(opts);
  if ("token" in c) {
    if (verb === "done") finishable(state, id, c.token);
    else held(state, id, c.token);
  } else decide(state, { type: "takeover", id, token: "check", planId: opts.planId! });
  return node;
}

/** 노드가 내야 할 결과가 없거나 스키마에 맞지 않는다. 아무것도 기록하지 않았으므로 고쳐서 다시 끝내면 된다. */
export class UnfitResult extends Error {}

function checkCompletable(state: GraphState, id: string, opts: CompleteOptions): NodeSpec {
  const node = checkAssignment(state, id, opts, "done");
  const unfit = resultProblem(node, opts.result);
  if (unfit) {
    throw new UnfitResult(
      opts.result === undefined
        ? `node ${id} must hand over a result: ${resultSpec(node)}. Use ${mshCommand("done")} ${id} --result '<json>' (or --result-file f)`
        : `${id} is not finished: ${unfit}\nIt must be: ${resultSpec(node)}\nNothing was recorded. Correct the JSON and run the same done command again.`,
    );
  }
  if (node.planner) {
    const p = planOps(state.graph!, id, opts.result);
    if (p.error) throw new Error(`${id}: ${p.error}`);
  }
  return node;
}

/**
 * agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다.
 *
 * 배정 확인부터 완료 기록까지 그래프 잠금 하나 안에서 한 번 읽은 상태로 한다. 그래서 그 사이 배정이 넘어가거나
 * 노드가 바뀌거나 그래프가 초기화될 수 없다 (그런 기록도 모두 잠금 안에서만 쓰인다).
 *   배정 확인 → 작업 공간 커밋 → 산출물 확인 → applyWorkspace (stage → 설치 → applied) → finish.
 * 어느 단계에서 멈춰도 다시 done하면 멈춘 곳부터 잇고, 같은 변경을 두 번 넣지 않는다.
 * 반영이 충돌하면 노드를 실패로 기록하고 CompleteResult.failed로 알린다.
 * takeover는 리드가 직접 끝내는 것이라 이전 담당자의 작업 공간은 반영하지 않는다.
 */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): CompleteResult {
  // 잠금 밖의 빠른 거절: 판정은 아래 잠금 안에서 다시 한다.
  checkCompletable(assignmentState(store, opts.planId), id, opts);
  const original = opts.summary ?? "done";
  const summary = limitSummary(original);
  const output = opts.output ?? "";

  let after: { node: NodeSpec; by?: string } | undefined;
  const outcome = store.withLock((): CompleteResult => {
    const state = assignmentState(store, opts.planId);
    const node = checkCompletable(state, id, opts);
    const missing = () =>
      new Error(`node ${id} declares outputs ${node.outputs!.join(", ")}, but no file matches. Write them, then ${mshCommand("done")} again (or ${mshCommand("fail")} ${id})`);
    const c = claimOf(opts);
    const takingOver = "takeover" in c;
    const token = "token" in c ? c.token : randomUUID();
    const ns0 = state.nodes.get(id)!;
    if (!takingOver) {
      // 다른 에이전트의 질문이나 바뀐 약속을 못 본 채 끝내지 않게 한 번 막는다.
      const inbox = closeInbox(store, token);
      if (inbox) return { unread: inbox };
    }
    let files: string[] | undefined;
    if (!takingOver && ns0.claimWorkspace) {
      const share = sharePaths(state.graph!);
      // 작업 공간을 커밋하고 선언한 산출물이 그 안에 있는지 본다. 여기서 멈추면 아무것도 기록되지 않는다.
      const commit = commitWorkspace(ns0.claimWorkspace, `${id}: ${summary.split("\n")[0]}`, share);
      if (node.outputs && hashOutputs(ns0.claimWorkspace, node.outputs) === null) throw missing();
      const r = applyWorkspace(store, id, token, ns0.claimWorkspace, commit, share);
      if (r.failed) {
        transition(store, { type: "fail", id, token, reason: r.failed });
        return { failed: r.failed };
      }
      files = r.files;
    }
    const ns = deriveState(store.events()).nodes.get(id)!;
    // 선언한 산출물이 없으면 받지 않는다. 있으면 그 내용이 출력 해시에 들어간다 (반영 뒤의 본 트리 기준).
    const made = node.outputs && hashInputs(store.root, node.outputs);
    const outputs = made && outputsHash(made);
    if (outputs === null) throw missing();
    const work = workFingerprint(store.root, node, id);
    const outputHash = sha256(`${original}\n${output}${opts.result !== undefined ? `\n${JSON.stringify(opts.result)}` : ""}${outputs ? `\noutputs ${outputs}` : ""}${work ? `\nwork ${work}` : ""}`);
    const logPath = store.logPath(id);
    writeFileSync(logPath, output || original);
    const withResult = opts.result !== undefined ? { result: opts.result } : {};
    settleApproved(store, state, id, files);
    // 캐시는 내용 주소라 finish 전에 써도 무해하다.
    if (ns.key && reviewKeyMatches(store, state, id, ns.key, !!ns0.claimWorkspace)) {
      store.cachePut(ns.key, { outputHash, summary, ...withResult, ...(outputs ? { outputs, files: made } : {}) }, logPath);
    }
    if (takingOver) transition(store, { type: "takeover", id, token, planId: opts.planId! });
    transition(store, { type: "finish", id, token, outputHash, summary, ...withResult, ...rewroteField(store, id, files), ...(opts.next ? { next: true } : {}) });
    if (!takingOver && ns0.claimedAt && node.team) {
      const t = detectTouched(store, state, id, ns0.claimedAt, files);
      if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
    }
    // 인수했으면 답한 쪽은 리드다 (이전 담당자가 아니다).
    after = { node, by: takingOver ? undefined : ns0.claimedBy };
    return {};
  });
  if (outcome.failed || outcome.unread || !after) return outcome;
  const { node, by } = after;
  if (node.askedBy && node.role) addNote(store, node.role, `Q from ${node.askedBy}: ${node.agent}\nA from ${by ?? "lead"}: ${summary}`, by ?? "lead");
  return {};
}

export type FailOptions = Claim & { reason?: string };

/** agent 노드를 실패로 마친다. */
export function failAgent(store: Store, id: string, opts: FailOptions): void {
  const reason = opts.reason ?? "failed";
  const c = claimOf(opts);
  store.withLock(() => {
    // 멤버가 자기 작업 공간에서 한 일은 실패하면 본 트리에 들어오지 않는다.
    const apart = !!deriveState(store.events()).nodes.get(id)?.claimWorkspace;
    const rewrote = rewroteField(store, id, apart ? [] : undefined);
    if ("token" in c) {
      transition(store, { type: "fail", id, token: c.token, reason, ...rewrote });
      return;
    }
    if (opts.planId !== undefined) assignmentState(store, opts.planId);
    const token = randomUUID();
    transition(store, { type: "takeover", id, token, planId: opts.planId! });
    transition(store, { type: "fail", id, token, reason, ...rewrote });
  });
}
