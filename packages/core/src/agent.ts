import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashOutputs, sha256 } from "./hash.js";
import { detectTouched, isolationOf, snapshotClaim } from "./members.js";
import { addNote } from "./notes.js";
import { canTake, routeOf } from "./runners.js";
import { deriveState, upstreamOf, type GraphState, type Upstream } from "./state.js";
import { planOps, resultSpec } from "./reshape.js";
import type { Store } from "./store.js";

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
  /** 이 배정의 claim 토큰. msh done/fail --claim으로 넘기면 그 사이 다른 쪽에 다시 넘어간 노드를 건드리지 않는다. */
  claim?: string;
  /** 지시문과 같은 시점에 확정한 노드의 cwd와 model (claim 뒤에 노드가 교체돼도 이 배정의 값). */
  cwd?: string;
  model?: string;
  /** 노드가 ready가 된 회차. */
  epoch?: number;
}

export interface ClaimOptions {
  /** 이 노드만. */
  only?: string;
  /** claim하는 멤버. 생략하면 리드(호스트): 팀이 없는 노드만. */
  member?: { name: string; team: string; roles: string[] };
  /** 멤버가 아닌 claim의 이름 (클라이언트 서브에이전트에게 넘길 때, 예: claude-code). */
  as?: string;
  /** 멤버가 아닌 claim의 종류. client면 리드 클라이언트의 서브에이전트가 처리 중이라는 뜻 (msh wait가 진행 중으로 본다). */
  owner?: "client";
  /** 이 시각(ISO)까지 msh done이 없으면 claim이 풀린다 (releaseExpired). */
  until?: string;
}

/** 준비된 agent 노드 하나를 claim한다. 없으면 null. */
export function claimNext(store: Store, opts: ClaimOptions = {}): AgentTask | null {
  const { only, member } = opts;
  const by = member?.name ?? opts.as;
  // 노드 고르기, claim 기록, 지시문 확정을 한 잠금 안에서 같은 상태로 한다. 그래서 돌려주는 지시문과 토큰은 늘 같은 배정의 것이다
  // (잠금 밖에서 고르면 그 사이 지시문이 바뀐 노드에 새 토큰과 옛 지시문이 함께 나갈 수 있다).
  const claimed = store.withLock(() => {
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
    // 작업 설명(선행 로그 조회 포함)을 claim 기록보다 먼저 만든다: 여기서 실패하면 아무 배정도 남지 않는다.
    const task = describeTask(state, id, store);
    if (!task) return null;
    const token = randomUUID();
    const owner = member ? "member" : opts.owner;
    store.append({ type: "claim", id, token, ...(by ? { by } : {}), ...(owner ? { owner } : {}), ...(opts.until ? { until: opts.until } : {}) });
    const claimedNs = deriveState(store.events()).nodes.get(id);
    if (claimedNs?.claimToken !== token) return null;
    return { task: { ...task, claim: token, ...(claimedNs.epoch !== undefined ? { epoch: claimedNs.epoch } : {}) }, team: graph.nodes[id]!.team, graph };
  });
  if (!claimed) return null;
  // 같은 폴더에서 일하는 팀 노드: 끝날 때 경계 침범을 가려내려고 지금 바뀌어 있는 파일을 적어 둔다.
  const { team, graph } = claimed;
  if (team && graph.teams && isolationOf(graph, team) === "shared") {
    try {
      snapshotClaim(store, claimed.task.id);
    } catch (e) {
      // 받은 쪽이 토큰을 얻지 못했으니 아무도 끝낼 수 없다: 이 배정을 돌려놓는다 (그 사이 다른 배정이 됐으면 그대로).
      const { id, claim } = claimed.task;
      store.withLock(() => store.append({ type: "release", ids: [id], reason: "could not prepare the task", tokens: { [id]: claim! } }));
      throw e;
    }
  }
  return claimed.task;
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
      ...(node.cwd ? { cwd: node.cwd } : {}),
      ...(node.model ? { model: node.model } : {}),
      ...(state.nodes.get(id)?.epoch !== undefined ? { epoch: state.nodes.get(id)!.epoch } : {}),
      upstream: upstreamOf(state, id, store && ((dep) => store.outputLog(dep))),
    };
  }
}

// ---- 배정과 완료 ----
//
// 배정(assignment)은 claim 순간 한 번 확정되는 기록이다: 노드 id, 그 노드가 ready가 된 회차(epoch), claim 토큰, 캐시 키,
// 그리고 그때의 지시문·cwd·model(AgentTask). 배정 상태를 바꾸는 모든 경로는 그래프 잠금(store.withLock) 안에서 기록한다:
//   claim(claimNext), 완료·실패(completeAgent/failAgent, 멤버 worktree 반영 포함), 해제(만료, 멤버 종료, msh release,
//   그래프 수정의 재배정), 재평가(reset, requeue, rerun, plan, patch).
// 완료·실패는 호출한 쪽이 처음 본 배정을 잠금 안에서 그대로인지(stillAssigned) 대조한 뒤에만 기록한다.

/** 처음 관찰한 배정. 상태, 회차, claim 토큰, 캐시 키, 기록된 시도 수가 모두 같아야 같은 배정이다. */
export interface Assignment {
  id: string;
  status: string;
  epoch?: number;
  token?: string;
  key?: string;
  attempts: number;
}

export function observeAssignment(state: GraphState, id: string): Assignment | undefined {
  const ns = state.nodes.get(id);
  return ns && { id, status: ns.status, epoch: ns.epoch, token: ns.claimToken, key: ns.key, attempts: ns.attempts ?? 0 };
}

export function stillAssigned(state: GraphState, a: Assignment): boolean {
  const now = observeAssignment(state, a.id);
  return (
    now !== undefined &&
    now.status === a.status &&
    now.epoch === a.epoch &&
    now.token === a.token &&
    now.key === a.key &&
    now.attempts === a.attempts
  );
}

/** claim 토큰이 주어졌으면 그 배정이 아직 유효한지 본다. 아니면 오류. */
export function checkClaim(id: string, ns: { status: string; claimToken?: string }, claim: string | undefined): void {
  if (claim === undefined) return;
  if (ns.status !== "claimed" || ns.claimToken !== claim) {
    throw new Error(
      `node ${id} is no longer assigned to you (your claim expired or was released, and it ${ns.status === "claimed" ? "was handed to someone else" : `is now ${ns.status}`}). Your result was not recorded; stop working on it.`,
    );
  }
}

const reassigned = (id: string) => `node ${id} was reassigned or changed while you finished it; your result was not recorded. Stop working on it.`;

/**
 * 배정을 쥐고 일한 쪽(팀 멤버 등)이 그 배정을 끝낼 때 할 일. core가 잠금 안에서, 노드의 배정이 그대로임을 대조한 뒤에 부른다.
 * 완료·실패는 이 한 경로로만 쥔 쪽의 작업 공간을 반영하고 쥔 쪽을 풀어 준다.
 */
export interface Holder {
  /** 쥔 쪽의 기록도 지금 바로 이 배정을 가리키는가. 아니면 apply와 release를 부르지 않는다 (그쪽이 지금 하는 다른 일을 건드리지 않게). */
  holds(): boolean;
  /** 완료를 기록하기 전에: 쥔 쪽의 작업 공간을 본 트리에 반영한다. 실패하면 노드를 그 이유로 실패 처리한다. */
  apply?(): { ok: true; files?: string[] } | { ok: false; reason: string };
  /** 완료·실패를 기록한 직후: 쥔 쪽을 풀어 준다. */
  release(): void;
}

export interface CompleteOptions {
  summary?: string;
  outputFile?: string;
  /** 이 작업이 바꾼 파일을 정확히 알 때 (worktree). */
  files?: string[];
  /** 구조화된 결과 (JSON). 노드에 result가 선언돼 있으면 필요하다. */
  result?: unknown;
  /** 이 결과를 낸 배정의 claim 토큰. 있으면 지금 claim과 같아야 받는다. */
  claim?: string;
  /** 호출한 쪽이 처음 관찰한 배정 (CLI가 파일을 읽기 전에 본 것). 없으면 지금 관찰한다. */
  seen?: Assignment;
  /** 이 배정을 쥐고 일한 쪽 (팀 멤버). */
  holder?: Holder;
}

export interface CompleteResult {
  /** 작업 공간 반영(holder.apply)이 실패해 노드를 실패로 기록했을 때 그 이유. */
  failed?: string;
}

/**
 * agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다.
 * 순서 (모두 한 잠금 안): 배정 대조 → 쥔 쪽 대조와 작업 공간 반영(holder) → 산출물 해시 → 로그 공개 → 캐시 → finish 기록 → 쥔 쪽 해제.
 * 파일 작업이 finish보다 먼저라서 중간에 실패해도 노드는 성공이 아니고 다시 done할 수 있다.
 */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): CompleteResult {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  checkClaim(id, ns, opts.claim);
  // failed도 받는다: 러너가 실패로 판정했지만 결과가 괜찮을 때 덮어쓴다.
  if (!["claimed", "ready", "failed"].includes(ns.status)) throw new Error(`node ${id} is ${ns.status}, not claimed`);
  if (opts.seen && !stillAssigned(state, opts.seen)) throw new Error(reassigned(id));
  const seen = opts.seen ?? observeAssignment(state, id)!;
  const node = state.graph!.nodes[id]!;
  if (resultSpec(node) && opts.result === undefined) {
    throw new Error(`node ${id} must hand over a result: ${resultSpec(node)}. Use msh done ${id} --result '<json>' (or --result-file f)`);
  }
  if (node.planner) {
    const p = planOps(state.graph!, id, opts.result);
    if (p.error) throw new Error(`${id}: ${p.error}`);
  }
  const summary = opts.summary ?? "done";
  const output = opts.outputFile ? readFileSync(opts.outputFile, "utf8") : "";
  const logPath = store.logPath(id);
  // 로그는 이 호출만의 파일에 먼저 쓰고, 완료가 받아들여질 때 노드의 로그(runs/<id>/log)로 옮긴다.
  const attemptLog = join(store.runDir(id), `log-${randomUUID()}`);
  writeFileSync(attemptLog, output || summary);
  const withResult = opts.result !== undefined ? { result: opts.result } : {};
  let files = opts.files;
  let outcome: "done" | "changed" | { failed: string };
  try {
    outcome = store.withLock(() => {
      if (!stillAssigned(deriveState(store.events()), seen)) return "changed" as const;
      const holder = opts.holder?.holds() ? opts.holder : undefined;
      const applied = holder?.apply?.();
      if (applied && !applied.ok) {
        store.append({ type: "finish", id, status: "failed", key: seen.key, summary: applied.reason, ...(opts.claim !== undefined ? { claim: opts.claim } : {}) });
        holder!.release();
        return { failed: applied.reason };
      }
      if (applied?.files) files = applied.files;
      // 선언한 산출물이 없으면 받지 않는다. 있으면 그 내용이 출력 해시에 들어간다 (worktree 반영 뒤의 본 트리 기준).
      const outputs = node.outputs ? hashOutputs(store.root, node.outputs) : undefined;
      if (outputs === null) throw new Error(`node ${id} declares outputs ${node.outputs!.join(", ")}, but no file matches. Write them, then msh done again (or msh fail ${id})`);
      const outputHash = sha256(`${summary}\n${output}${opts.result !== undefined ? `\n${JSON.stringify(opts.result)}` : ""}${outputs ? `\noutputs ${outputs}` : ""}`);
      renameSync(attemptLog, logPath);
      if (seen.key) store.cachePut(seen.key, { outputHash, summary, ...withResult, ...(outputs ? { outputs } : {}) }, logPath);
      store.append({ type: "finish", id, status: "succeeded", key: seen.key, outputHash, summary, ...withResult, ...(opts.claim !== undefined ? { claim: opts.claim } : {}) });
      holder?.release();
      return "done" as const;
    });
  } finally {
    rmSync(attemptLog, { force: true });
  }
  if (outcome === "changed") throw new Error(reassigned(id));
  if (typeof outcome === "object") return outcome;
  if (node.askedBy && node.role) {
    addNote(store, node.role, `Q from ${node.askedBy}: ${node.agent}\nA from ${ns.claimedBy ?? "lead"}: ${summary}`, ns.claimedBy ?? "lead");
  }
  if (ns.claimedAt && node.team) {
    const t = detectTouched(store, state, id, ns.claimedAt, files);
    if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
  }
  return {};
}

export interface FailOptions {
  reason?: string;
  /** 이 실패를 낸 배정의 claim 토큰. 있으면 지금 claim과 같아야 받는다. */
  claim?: string;
  /** 호출한 쪽이 처음 관찰한 배정. 없으면 지금 관찰한다. */
  seen?: Assignment;
  /** 이 배정을 쥐고 일한 쪽 (팀 멤버). 실패를 기록한 뒤 풀어 준다. */
  holder?: Holder;
}

/** agent 노드를 실패로 마친다. 배정이 그대로일 때만 (잠금 안에서 대조). */
export function failAgent(store: Store, id: string, opts: FailOptions = {}): void {
  const { reason, claim } = opts;
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  checkClaim(id, ns, claim);
  if (ns.status !== "claimed" && ns.status !== "ready") throw new Error(`node ${id} is ${ns.status}, not claimed`);
  if (opts.seen && !stillAssigned(state, opts.seen)) throw new Error(reassigned(id));
  const seen = opts.seen ?? observeAssignment(state, id)!;
  const recorded = store.withLock(() => {
    if (!stillAssigned(deriveState(store.events()), seen)) return false;
    store.append({ type: "finish", id, status: "failed", key: seen.key, summary: reason ?? "failed", ...(claim !== undefined ? { claim } : {}) });
    if (opts.holder?.holds()) opts.holder.release();
    return true;
  });
  if (!recorded) throw new Error(reassigned(id));
}
