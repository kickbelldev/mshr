import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashOutputs, sha256 } from "./hash.js";
import { detectTouched, isolationOf, snapshotClaim } from "./members.js";
import { addNote } from "./notes.js";
import { canTake, routeOf } from "./runners.js";
import { deriveState, upstreamOf, type GraphState, type Upstream } from "./state.js";
import { planOps, resultSpec } from "./reshape.js";
import type { Event } from "./events.js";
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
    const token = randomUUID();
    const owner = member ? "member" : opts.owner;
    store.append({ type: "claim", id, token, ...(by ? { by } : {}), ...(owner ? { owner } : {}), ...(opts.until ? { until: opts.until } : {}) });
    const after = deriveState(store.events());
    if (after.nodes.get(id)?.claimToken !== token) return null;
    const task = describeTask(after, id, store);
    return task && { task: { ...task, claim: token }, team: graph.nodes[id]!.team, graph };
  });
  if (!claimed) return null;
  // 같은 폴더에서 일하는 팀 노드: 끝날 때 경계 침범을 가려내려고 지금 바뀌어 있는 파일을 적어 둔다.
  const { team, graph } = claimed;
  if (team && graph.teams && isolationOf(graph, team) === "shared") snapshotClaim(store, claimed.task.id);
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
      upstream: upstreamOf(state, id, store && ((dep) => store.outputLog(dep))),
    };
  }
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
  /** 호출한 쪽이 처음 관찰한 배정 (CLI가 결과 파일을 읽기 전에 본 것). 있으면 이 배정이 그대로일 때만 받는다. */
  seen?: Assignment;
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

/**
 * 처음 관찰한 배정. done, fail, 멤버 해제가 "그 배정이 아직 그대로인가"를 같은 규칙으로 판정한다:
 * 상태, claim 토큰, 캐시 키, 기록된 시도 수가 모두 같아야 한다 (노드가 교체·재배정·재평가되면 하나는 바뀐다).
 */
export interface Assignment {
  id: string;
  status: string;
  token?: string;
  key?: string;
  attempts: number;
}

export function observeAssignment(state: GraphState, id: string): Assignment | undefined {
  const ns = state.nodes.get(id);
  return ns && { id, status: ns.status, token: ns.claimToken, key: ns.key, attempts: ns.attempts ?? 0 };
}

export function stillAssigned(state: GraphState, a: Assignment): boolean {
  const now = observeAssignment(state, a.id);
  return now !== undefined && now.status === a.status && now.token === a.token && now.key === a.key && now.attempts === a.attempts;
}

/**
 * 관찰한 배정이 그대로일 때만 finish를 기록하고, reducer가 실제로 받아들였는지(시도 수가 늘었는지) 확인한다.
 * claim·해제·재평가(reset)·그래프 수정이 모두 같은 잠금 안에서 기록되므로 판정 도중에 배정이 바뀌지 않는다.
 * 받아들였으면 onAccepted를 잠금 안에서 부른다 (로그 공개, 캐시).
 */
function recordFinish(store: Store, seen: Assignment, event: Extract<Event, { type: "finish" }>, prepare?: () => void): boolean {
  return store.withLock(() => {
    if (!stillAssigned(deriveState(store.events()), seen)) return false;
    // 파일 작업(로그 공개, 캐시)을 finish보다 먼저 끝낸다: 디스크가 차서 실패하면 노드는 아직 성공이 아니고 다시 done할 수 있다.
    // 배정이 그대로인 것을 잠금 안에서 확인했으므로 아래 finish는 받아들여진다.
    prepare?.();
    store.append(event);
    const after = observeAssignment(deriveState(store.events()), seen.id);
    return after !== undefined && after.attempts !== seen.attempts;
  });
}

/** agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다. */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  // failed도 받는다: 러너가 실패로 판정했지만 결과가 괜찮을 때 덮어쓴다.
  checkClaim(id, ns, opts.claim);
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
  // 로그는 이 시도만의 파일에 먼저 쓰고, 완료가 받아들여진 뒤에야 노드의 로그(runs/<id>/log)로 옮긴다.
  // 그래서 넘겨받은 뒤 늦게 온 이전 담당자의 출력이 새 담당자의 로그나 캐시에 섞이지 않는다.
  // 파일 이름은 호출마다 새로 (같은 토큰으로 리드와 서브에이전트가 동시에 done해도 섞이지 않게).
  const attemptLog = join(store.runDir(id), `log-${randomUUID()}`);
  writeFileSync(attemptLog, output || summary);
  const withResult = opts.result !== undefined ? { result: opts.result } : {};
  // 선언한 산출물이 없으면 받지 않는다. 있으면 그 내용이 출력 해시에 들어간다.
  const files = node.outputs ? hashOutputs(store.root, node.outputs) : undefined;
  if (files === null) {
    rmSync(attemptLog, { force: true });
    throw new Error(`node ${id} declares outputs ${node.outputs!.join(", ")}, but no file matches. Write them, then msh done again (or msh fail ${id})`);
  }
  const outputHash = sha256(`${summary}\n${output}${opts.result !== undefined ? `\n${JSON.stringify(opts.result)}` : ""}${files ? `\noutputs ${files}` : ""}`);
  // 수락 여부는 잠금 안에서 한 번에 정한다: claim 확인 → finish 기록 → 받아들여졌는지 확인 → 로그 공개 → 캐시.
  // claim과 해제도 같은 잠금을 쓰므로 그 사이에 노드가 다른 쪽에 넘어갈 수 없다.
  const event = { type: "finish", id, status: "succeeded", key: seen.key, outputHash, summary, ...withResult, ...(opts.claim !== undefined ? { claim: opts.claim } : {}) } as const;
  const accepted = recordFinish(store, seen, event, () => {
    renameSync(attemptLog, logPath);
    if (seen.key) store.cachePut(seen.key, { outputHash, summary, ...withResult, ...(files ? { outputs: files } : {}) }, logPath);
  });
  if (!accepted) {
    rmSync(attemptLog, { force: true });
    throw new Error(reassigned(id));
  }
  if (node.askedBy && node.role) {
    addNote(store, node.role, `Q from ${node.askedBy}: ${node.agent}\nA from ${ns.claimedBy ?? "lead"}: ${summary}`, ns.claimedBy ?? "lead");
  }
  if (ns.claimedAt && node.team) {
    const t = detectTouched(store, state, id, ns.claimedAt, opts.files);
    if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
  }
}

const reassigned = (id: string) => `node ${id} was reassigned or changed while you finished it; your result was not recorded. Stop working on it.`;

export function failAgent(store: Store, id: string, reason?: string, claim?: string, seenFirst?: Assignment): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  checkClaim(id, ns, claim);
  if (ns.status !== "claimed" && ns.status !== "ready") throw new Error(`node ${id} is ${ns.status}, not claimed`);
  // 성공과 같은 규칙으로 기록하고, 실제로 받아들여졌는지 확인한다 (아니면 오류로 알려 CLI가 실패 코드를 낸다).
  if (seenFirst && !stillAssigned(state, seenFirst)) throw new Error(reassigned(id));
  const seen = seenFirst ?? observeAssignment(state, id)!;
  const accepted = recordFinish(store, seen, { type: "finish", id, status: "failed", key: seen.key, summary: reason ?? "failed", ...(claim !== undefined ? { claim } : {}) });
  if (!accepted) throw new Error(`node ${id} was reassigned or changed while you reported the failure; it was not recorded. Stop working on it.`);
}
