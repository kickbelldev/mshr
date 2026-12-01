import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { decide, held, Refusal, transition } from "./assign.js";
import { hashOutputs, sha256 } from "./hash.js";
import { detectTouched, isolationOf, loadMembers, sharePaths, snapshotClaim } from "./members.js";
import { addNote } from "./notes.js";
import { canTake, routeOf } from "./runners.js";
import { deriveState, upstreamOf, type GraphState, type Upstream } from "./state.js";
import { planOps, resultSpec } from "./reshape.js";
import type { Store } from "./store.js";
import { changedBetween, commitWorkspace, ensureApplied, syncWorktree } from "./worktree.js";

export interface AgentTask {
  id: string;
  instruction: string;
  /** 직접 의존 노드의 결과 요약. 원문은 msh show <id> --log. */
  upstream: Upstream[];
  /** 이 노드가 남길 결과(JSON)의 설명. 있으면 msh done --result로 넘긴다. */
  result?: string;
  /** msh rerun --note로 받은 피드백. */
  note?: string;
  team?: string;
  role?: string;
  /** 팀이 책임지는 파일. */
  owns?: string[];
  /** 이 배정의 token. msh done/fail에 --claim으로 넘긴다 (claim했을 때만). */
  claim?: string;
  /** 멤버 worktree를 맞출 때 버린 지난 작업의 흔적을 남긴 커밋. */
  leftover?: string;
}

export interface ClaimOptions {
  /** 이 노드만. */
  only?: string;
  /** claim하는 멤버. 생략하면 리드(호스트): 팀이 없는 노드만. worktree가 있으면 claim과 함께 본 트리 내용으로 맞춘다. */
  member?: { name: string; team: string; roles: string[]; worktree?: string };
}

/**
 * 준비된 agent 노드 하나를 claim한다. 없으면 null.
 * 고르기, 작업 설명, 작업 공간 준비, claim 기록을 한 잠금 안에서 같은 상태로 한다. 준비에 실패하면 아무것도 기록하지 않는다.
 */
export function claimNext(store: Store, opts: ClaimOptions = {}): AgentTask | null {
  const { only, member } = opts;
  const token = randomUUID();
  return store.withLock(() => {
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return null;
    const id = [...state.nodes].find(
      ([nid, ns]) =>
        ns.status === "ready" &&
        (!only || nid === only) &&
        (member ? canTake(graph, graph.nodes[nid]!, member) : only !== undefined || routeOf(graph, graph.nodes[nid]!).kind === "lead"),
    )?.[0];
    if (!id) return null;
    const task = describeTask(state, id, store);
    if (!task) return null;
    // 멤버 worktree를 본 트리의 지금 내용으로 맞춘다. 이 커밋이 done 때 반영의 시작점이다.
    const sync = member?.worktree ? syncWorktree(store, member.worktree, sharePaths(graph)) : undefined;
    // 같은 폴더에서 일하는 팀 노드: 끝날 때 경계 침범을 가려내려고 지금 바뀌어 있는 파일을 적어 둔다.
    const team = graph.nodes[id]!.team;
    if (!sync && team && graph.teams && isolationOf(graph, team) === "shared") snapshotClaim(store, id);
    for (const e of decide(state, { type: "claim", id, token, ...(member ? { by: member.name } : {}), ...(sync ? { base: sync.base } : {}) })) store.append(e);
    return { ...task, claim: token, ...(sync?.leftover ? { leftover: sync.leftover } : {}) };
  });
}

/** agent 노드의 작업 내용 (claim 없이). */
export function describeTask(state: GraphState, id: string, store?: Store): AgentTask | null {
  const node = state.graph?.nodes[id];
  if (!node || node.agent === undefined) return null;
  {
    return {
      id,
      instruction: node.agent ?? "",
      note: state.nodes.get(id)?.note,
      ...(node.team ? { team: node.team, owns: state.graph?.teams?.[node.team]?.owns ?? [] } : {}),
      ...(node.role ? { role: node.role } : {}),
      ...(resultSpec(node) ? { result: resultSpec(node) } : {}),
      upstream: upstreamOf(state, id, store && ((dep) => store.outputLog(dep))),
    };
  }
}

/** done/fail에 줄 배정: 받은 token, 또는 리드가 지금 맡아서(takeover) 끝낸다. */
export type Claim = { claim: string } | { takeover: true };

export type CompleteOptions = Claim & {
  summary?: string;
  outputFile?: string;
  /** 구조화된 결과 (JSON). 노드에 result가 선언돼 있으면 필요하다. */
  result?: unknown;
};

export interface CompleteResult {
  /** 쥔 쪽 작업 공간을 본 트리에 반영하지 못해 노드를 실패로 기록했을 때 그 이유. */
  failed?: string;
}

/** 배정을 쥔 멤버의 worktree (반영할 작업 공간). 리드나 worktree 없는 멤버면 없음. */
function workspaceOf(store: Store, state: GraphState, id: string): { path: string; share: string[] } | undefined {
  const ns = state.nodes.get(id);
  if (!ns?.claimedBy || ns.claimBase === undefined || !state.graph) return undefined;
  const path = loadMembers(store)[ns.claimedBy]?.worktree;
  return path ? { path, share: sharePaths(state.graph) } : undefined;
}

/** 리드가 노드를 맡고 token을 받는다 (실패한 노드를 고쳐 끝내거나, 쥔 쪽 대신 끝낼 때). */
export function takeover(store: Store, id: string): string {
  const token = randomUUID();
  transition(store, { type: "takeover", id, token });
  return token;
}

/**
 * agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다.
 *
 * 쥔 멤버에게 worktree가 있으면 저널 방식으로 반영한다:
 *   검증 (worktree 커밋, 산출물이 그 안에 있는지; 기록 없음) → stage(반영 예정 커밋) → 반영 → applied(체크포인트) → finish.
 * 반영은 거꾸로 빼낼 수 있으면 이미 들어간 것으로 보고 건너뛴다. 그래서 어느 단계에서 멈춰도 다시 done하면 멈춘 곳부터 잇고,
 * 같은 패치를 두 번 적용하지 않는다. 반영이 충돌하면(아무것도 들어가지 않는다) 노드를 실패로 기록하고 CompleteResult.failed로 알린다.
 */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): CompleteResult {
  const state0 = deriveState(store.events());
  if (state0.graph?.nodes[id]?.agent === undefined || !state0.nodes.has(id)) throw new Refusal("not-agent", `not an agent node: ${id}`);
  const node = state0.graph.nodes[id]!;
  if (resultSpec(node) && opts.result === undefined) {
    throw new Error(`node ${id} must hand over a result: ${resultSpec(node)}. Use msh done ${id} --result '<json>' (or --result-file f)`);
  }
  if (node.planner) {
    const p = planOps(state0.graph, id, opts.result);
    if (p.error) throw new Error(`${id}: ${p.error}`);
  }
  const summary = opts.summary ?? "done";
  const output = opts.outputFile ? readFileSync(opts.outputFile, "utf8") : "";
  const missing = () =>
    new Error(`node ${id} declares outputs ${node.outputs!.join(", ")}, but no file matches. Write them, then msh done again (or msh fail ${id})`);

  // 검증: 쥔 쪽 작업 공간을 커밋하고, 선언한 산출물이 그 안에 있는지 본다. 여기서 멈추면 아무것도 기록되지 않는다.
  if ("claim" in opts) held(state0, id, opts.claim);
  const ws = "claim" in opts ? workspaceOf(store, state0, id) : undefined;
  const commit = ws ? commitWorkspace(ws.path, `${id}: ${summary.split("\n")[0]}`, ws.share) : undefined;
  if (ws && node.outputs && hashOutputs(ws.path, node.outputs) === null) throw missing();

  let files: string[] | undefined;
  let claimedAt: string | undefined;
  let by: string | undefined;
  const outcome = store.withLock((): CompleteResult => {
    let state = deriveState(store.events());
    let token: string;
    if ("takeover" in opts) {
      // 리드에게는 반영할 작업 공간이 없다. 실패할 수 있는 일을 모두 마친 뒤 takeover와 finish를 함께 기록한다.
      token = randomUUID();
      decide(state, { type: "takeover", id, token });
    } else token = opts.claim;
    let ns = "claim" in opts ? held(state, id, token) : state.nodes.get(id)!;
    if (ws && commit) {
      const settle = (to: string): string | undefined => {
        const from = ns.checkpoint ?? ns.claimBase!;
        const r = ensureApplied(store, ws.path, from, to);
        if (!r.ok) {
          return (
            `could not apply ${ns.claimedBy}'s changes to the main tree (${r.files.join(", ")}): ${r.error}. ` +
            `They are kept as commit ${to.slice(0, 10)}; rerun the node to redo it on the current tree.`
          );
        }
        transition(store, { type: "applied", id, token, to });
        state = deriveState(store.events());
        ns = state.nodes.get(id)!;
        return undefined;
      };
      // 지난 시도가 반영 예정만 남기고 멈췄으면 그것부터 마무리한다.
      let failed = ns.staged !== undefined && ns.staged !== ns.checkpoint ? settle(ns.staged) : undefined;
      if (!failed && commit !== (ns.checkpoint ?? ns.claimBase)) {
        transition(store, { type: "stage", id, token, to: commit });
        ns = deriveState(store.events()).nodes.get(id)!;
        failed = settle(commit);
      }
      if (failed) {
        transition(store, { type: "fail", id, token, reason: failed });
        return { failed };
      }
      files = changedBetween(ws.path, ns.claimBase!, commit);
    }
    // 선언한 산출물이 없으면 받지 않는다. 있으면 그 내용이 출력 해시에 들어간다 (반영 뒤의 본 트리 기준).
    const outputs = node.outputs ? hashOutputs(store.root, node.outputs) : undefined;
    if (outputs === null) throw missing();
    const outputHash = sha256(`${summary}\n${output}${opts.result !== undefined ? `\n${JSON.stringify(opts.result)}` : ""}${outputs ? `\noutputs ${outputs}` : ""}`);
    const logPath = store.logPath(id);
    writeFileSync(logPath, output || summary);
    const withResult = opts.result !== undefined ? { result: opts.result } : {};
    // 캐시는 내용 주소라 finish 전에 써도 무해하다.
    if (ns.key) store.cachePut(ns.key, { outputHash, summary, ...withResult, ...(outputs ? { outputs } : {}) }, logPath);
    if ("takeover" in opts) transition(store, { type: "takeover", id, token });
    transition(store, { type: "finish", id, token, outputHash, summary, ...withResult });
    claimedAt = ns.claimedAt;
    by = ns.claimedBy;
    return {};
  });
  if (outcome.failed) return outcome;
  if (node.askedBy && node.role) addNote(store, node.role, `Q from ${node.askedBy}: ${node.agent}\nA from ${by ?? "lead"}: ${summary}`, by ?? "lead");
  if (claimedAt && node.team && !("takeover" in opts)) {
    const t = detectTouched(store, state0, id, claimedAt, files);
    if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
  }
  return {};
}

export type FailOptions = Claim & { reason?: string };

/** agent 노드를 실패로 마친다. */
export function failAgent(store: Store, id: string, opts: FailOptions): void {
  const reason = opts.reason ?? "failed";
  if ("claim" in opts) {
    transition(store, { type: "fail", id, token: opts.claim, reason });
    return;
  }
  store.withLock(() => {
    const token = randomUUID();
    transition(store, { type: "takeover", id, token });
    transition(store, { type: "fail", id, token, reason });
  });
}

/** done/fail에서 에이전트에게 알려 줄 마무리 명령. 받은 token이 들어 있다. */
export function finishCommands(task: Pick<AgentTask, "id" | "claim" | "result">, msh = "msh"): { done: string; fail: string } {
  const claim = task.claim ? ` --claim ${task.claim}` : " --takeover";
  return {
    done: `${msh} done ${task.id}${claim} --summary "..."${task.result ? " --result-file result.json" : ""}`,
    fail: `${msh} fail ${task.id}${claim} --reason "..."`,
  };
}
