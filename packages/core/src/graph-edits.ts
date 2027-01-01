import { questionPrompt } from "./messages.js";
import { isDeepStrictEqual } from "node:util";
import { alwaysRuns } from "./cache-reuse.js";
import { nodeKind } from "./graph.js";
import { currentPlan } from "./plan.js";
import { type TimedEvent } from "./events.js";
import { PatchError, patchGraph, preparePatch } from "./patch.js";
import { missingSkills, type SkillUser } from "./skills.js";
import { mergeTeams, removeTeam, type Caller } from "./session.js";
import { deriveState, hasStarted, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { Budget, PatchOp } from "./types.js";

function resumePlan(events: TimedEvent[]): string | undefined {
  return hasStarted(events) ? currentPlan(events)?.id : undefined;
}

/** 편집이 거둔 배정. by, session: 멤버와 그 세션. client: 서브에이전트에게 넘긴 클라이언트. 둘 다 없으면 리드가 직접 쥔 것. */
export interface ReleasedClaim {
  id: string;
  by?: string;
  session?: string;
  client?: string;
  /** 스스로 가져간 배정이면 그 서브에이전트를 띄울 때 넘긴 작업. */
  startedAs?: string;
}

function releasedClaims(before: GraphState, after: GraphState): ReleasedClaim[] {
  return [...before.nodes]
    .filter(([id, ns]) => ns.status === "claimed" && after.nodes.get(id)?.status !== "claimed")
    .map(([id, ns]) => ({
      id,
      ...(ns.claimedBy ? { by: ns.claimedBy } : {}),
      ...(ns.claimSession ? { session: ns.claimSession } : {}),
      ...(ns.claimClient ? { client: ns.claimClient } : {}),
      ...(ns.claimStartedAs ? { startedAs: ns.claimStartedAs } : {}),
    }));
}

/** 새로 넣거나 바꾸는 노드가 이 컴퓨터에 없는 스킬을 쓰면 거절한다. 이미 있던 노드는 보지 않는다: 관계없는 편집까지 막힌다. */
function requireSkills(user: SkillUser, ops: PatchOp[]): void {
  const errors = ops.flatMap((op) => (op.op === "add" || op.op === "replace") && Array.isArray(op.node?.skills) ? missingSkills(user, { [op.id]: op.node }) : []);
  if (errors.length) throw new PatchError(errors);
}

/** Replay the same proposed events as patchGraph against one journal snapshot. */
export function previewEdits(events: TimedEvent[], ops: PatchOp[], user: SkillUser) {
  requireSkills(user, ops);
  const before = deriveState(events);
  const { result, events: proposed } = preparePatch(before, ops);
  const ts = new Date().toISOString();
  const after = deriveState([...events, ...proposed.map(event => ({ ...event, ts }))]);
  const released = releasedClaims(before, after).map(({ id }) => id);
  const removed = [...before.nodes.keys()].filter(id => !after.nodes.has(id));
  const affected = new Set([...result.reset, ...released, ...removed]);
  for (const [id, node] of Object.entries(result.graph.nodes)) {
    if (!isDeepStrictEqual(before.graph?.nodes[id], node)) affected.add(id);
  }
  const unchanged = [...after.nodes.keys()].filter(id => !affected.has(id));
  return { rev: before.rev, affected: [...affected], reset: result.reset, force: result.force, removed, released, unchanged };
}

/** 노드들을 다시 돌리면 이미 했거나 하고 있는 나머지가 어떻게 되는지. 아직 시작하지 않은 노드는 달라질 것이 없어 넣지 않는다. */
export interface RerunImpact {
  /** 받은 답이 사라져 사용자에게 다시 물을 승인 */
  asks: string[];
  /** 앞의 결과가 그대로여도 다시 도는 것 */
  again: string[];
  /** 앞의 결과가 달라지면 다시 도는 것 */
  maybe: string[];
  /** 지금 결과를 그대로 쓰는 것 */
  kept: string[];
}

/** applyEdits로 ids를 rerun하기 전에, 같은 편집이 무엇을 다시 평가할지 본다. */
export function rerunImpact(events: TimedEvent[], ids: string[]): RerunImpact {
  const state = deriveState(events);
  const reset = new Set(preparePatch(state, ids.map((id) => ({ op: "rerun", id }))).result.reset);
  const impact: RerunImpact = { asks: [], again: [], maybe: [], kept: [] };
  for (const [id, { status, stoppedBy }] of state.nodes) {
    // 사용자가 멈춘 노드는 그 노드를 다시 돌리라고 하기 전에는 그대로 멈춰 있다 (state.ts).
    if (ids.includes(id) || stoppedBy || status === "pending" || status === "ready") continue;
    if (!reset.has(id)) {
      if (status === "succeeded" || status === "cached") impact.kept.push(id);
    } else if (status === "skipped") impact.maybe.push(id);
    else if (nodeKind(state.graph!.nodes[id]!) === "approval") impact.asks.push(id);
    // 맡긴 배정은 거두고, 실패는 캐시에 없다.
    else if (status === "claimed" || status === "failed" || alwaysRuns(state, id, reset)) impact.again.push(id);
    else impact.maybe.push(id);
  }
  return impact;
}

/** 편집, 배정 해제 알림, 재실행 대상은 모두 같은 그래프 상태를 기준으로 한다. */
export function applyEdits(store: Store, ops: PatchOp[]) {
  requireSkills(store, ops);
  return store.withLock(() => {
    const before = deriveState(store.events());
    const result = patchGraph(store, ops);
    const events = store.events();
    const after = deriveState(events);
    const released = releasedClaims(before, after);
    const planned = currentPlan(events)?.event;
    const source = planned?.type === "plan" ? planned.source : undefined;
    return { result, released, source, resume: resumePlan(events) };
  });
}

export function editTeam(store: Store, name: string, action: "remove" | { into: string }) {
  return store.withLock(() => {
    const merged = action === "remove" ? undefined : mergeTeams(store, name, action.into);
    if (action === "remove") removeTeam(store, name);
    return { merged, resume: resumePlan(store.events()) };
  });
}

export function updateBudget(store: Store, changes: Budget | null) {
  return store.withLock(() => {
    const state = deriveState(store.events());
    if (!state.graph) throw new Error("no graph");
    const budget = changes === null ? null : { ...state.graph?.budget, ...changes };
    patchGraph(store, [{ op: "budget", budget }]);
    return resumePlan(store.events());
  });
}

export function addQuestion(store: Store, role: string, text: string, caller?: Caller, wait = false) {
  return store.withLock(() => {
    const events = store.events();
    const graph = deriveState(events).graph;
    if (!graph) return null;
    let n = 1;
    while (`ask-${n}` in graph.nodes) n++;
    const id = `ask-${n}`;
    const asker = caller?.name ?? "lead";
    const result = patchGraph(store, [{
      op: "add", id,
      node: {
        agent: questionPrompt(asker, role, text),
        role,
        askedBy: asker,
        ...(caller?.session ? { askedSession: caller.session } : {}),
        ...(wait ? { askWaits: true } : {}),
      },
    }]);
    return { id, planId: currentPlan(events)!.id, questionId: result.graph.nodes[id]!.questionId! };
  });
}

export function questionState(store: Store, question: NonNullable<ReturnType<typeof addQuestion>>) {
  const events = store.events();
  if (currentPlan(events)?.id !== question.planId) return { kind: "replanned" } as const;
  const state = deriveState(events);
  if (state.graph?.nodes[question.id]?.questionId !== question.questionId) return { kind: "removed" } as const;
  const node = state.nodes.get(question.id);
  if (!node) return { kind: "removed" } as const;
  const answered = node.status === "cached" || node.status === "succeeded" || node.status === "failed";
  return { kind: "current", answered, status: node.status, summary: node.summary } as const;
}
