import { currentPlan } from "./plan.js";
import { type TimedEvent } from "./events.js";
import { patchGraph } from "./patch.js";
import { mergeTeams, removeTeam, type Caller } from "./session.js";
import { deriveState, hasStarted } from "./state.js";
import type { Store } from "./store.js";
import type { Budget, PatchOp } from "./types.js";

function resumePlan(events: TimedEvent[]): string | undefined {
  return hasStarted(events) ? currentPlan(events)?.id : undefined;
}

/** 편집, 배정 해제 알림, 재실행 대상은 모두 같은 그래프 상태를 기준으로 한다. */
export function applyEdits(store: Store, ops: PatchOp[]) {
  return store.withLock(() => {
    const before = deriveState(store.events());
    const result = patchGraph(store, ops);
    const events = store.events();
    const after = deriveState(events);
    const released = [...before.nodes]
      .filter(([id, ns]) => ns.status === "claimed" && after.nodes.get(id)?.status !== "claimed")
      .map(([id, ns]) => [id, ns.claimedBy, ns.claimSession] as const);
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
    patchGraph(store, [{
      op: "add", id,
      node: {
        agent: `Question from ${asker} for the ${role} role: ${text}\nAnswer it in your summary (concise, concrete). Do not change files unless the question asks you to.`,
        role,
        askedBy: asker,
        ...(caller?.session ? { askedSession: caller.session } : {}),
        ...(wait ? { askWaits: true } : {}),
      },
    }]);
    return { id, planId: currentPlan(events)!.id, created: events.length };
  });
}

export function questionState(store: Store, question: NonNullable<ReturnType<typeof addQuestion>>) {
  const events = store.events();
  if (currentPlan(events)?.id !== question.planId) return { kind: "replanned" } as const;
  // 같은 계획에서도 삭제한 질문 번호를 다시 사용할 수 있다.
  for (let i = question.created + 1; i < events.length; i++) {
    const event = events[i]!;
    if (event.type === "patch" && event.ops.some(op => (op.op === "remove" || op.op === "replace") && op.id === question.id)) {
      return { kind: "removed" } as const;
    }
  }
  const node = deriveState(events).nodes.get(question.id);
  if (!node) return { kind: "removed" } as const;
  const answered = node.status === "cached" || node.status === "succeeded" || node.status === "failed";
  return { kind: "current", answered, status: node.status, summary: node.summary } as const;
}
