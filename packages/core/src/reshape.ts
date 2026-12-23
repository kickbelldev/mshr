import { budgetUse, overBudget } from "./budget.js";
import { cacheLookup } from "./cache-reuse.js";
import type { TimedEvent } from "./events.js";
import { ancestors, isDynamicEach } from "./graph.js";
import { sha256 } from "./hash.js";
import { applyPatch, PatchError } from "./patch.js";
import { resolveNodeRunner } from "./runners.js";
import { isDepSatisfied, isOk, launchable, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { Condition, GraphSpec, PatchOp } from "./types.js";

// 실행 중에 그래프 모양을 다시 짜는 일: 앞 노드의 결과로 템플릿을 펼치고(each.from), 계획 노드의 수정안을 적용하고,
// 조건(when)으로 노드를 건너뛴다. 엔진의 워커 루프가 부른다.

/** 결과 안의 값: "a.b.0.c" 같은 점 경로. 없으면 undefined. */
export function valueAt(result: unknown, path?: string): unknown {
  if (!path) return result;
  let cur: unknown = result;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

const text = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/**
 * 목록을 펼칠 항목으로: 객체 항목은 필드마다 {이름}, 값 하나짜리 항목은 {item}.
 * 모든 항목에 {index}(1부터)와 {item}(항목 전체를 글로)이 있다.
 */
export function listEntries(value: unknown): Record<string, string>[] | string {
  if (!Array.isArray(value)) return `expected a list, got ${value === undefined ? "nothing" : typeof value}`;
  return value.map((v, i) => {
    const base = { index: String(i + 1), item: text(v) };
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return { ...base, ...Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, text(x)])) };
    }
    return base;
  });
}

/** 조건을 평가한다. 다른 비교가 없으면 값이 참인지 본다. */
export function evalCondition(cond: Condition, state: GraphState): { pass: boolean; value: unknown } {
  const value = valueAt(state.nodes.get(cond.from)?.result, cond.path);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let pass: boolean;
  if ("equals" in cond) pass = same(value, cond.equals);
  else if ("notEquals" in cond) pass = !same(value, cond.notEquals);
  else if (Array.isArray(cond.in)) pass = cond.in.some((x) => same(value, x));
  else pass = Array.isArray(value) ? value.length > 0 : !!value;
  return { pass, value };
}

/** when 조건이 거짓이라 건너뛰어야 하는 이유. 조건이 없거나 참이면 null. */
export function whenSkipReason(state: GraphState, id: string): string | null {
  const cond = state.graph?.nodes[id]?.when;
  if (!cond) return null;
  const res = evalCondition(cond, state);
  return res.pass ? null : `${describeCondition(cond)} was false (value: ${JSON.stringify(res.value) ?? "none"})`;
}

/** 노드를 건너뛸 수 있는 이유 (상위가 모두 skipped이거나 when 조건이 거짓). */
export function skipReason(state: GraphState, id: string): string | null {
  const node = state.graph?.nodes[id];
  if (!node) return null;
  const needs = node.needs ?? [];
  if (needs.length > 0 && needs.every((d) => state.nodes.get(d)?.status === "skipped")) {
    return "everything it waits for was skipped";
  }
  return whenSkipReason(state, id);
}

/** 계획 노드가 쓸 수 있는 연산. */
const PLAN_OPS = new Set(["add", "replace", "remove", "rewire"]);

/**
 * 계획 노드의 결과를 적용할 수정 연산으로 바꾼다. 결과는 { ops: [...] } 또는 연산 목록.
 * 자기와 자기 위쪽 노드는 못 바꾼다. 이미 있는 노드의 add는 replace로 바꾼다 (계획 노드를 다시 돌려도 되게).
 */
export function planOps(graph: GraphSpec, id: string, result: unknown): { ops?: PatchOp[]; error?: string } {
  const list = Array.isArray(result) ? result : (result as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(list)) return { error: 'a planner result must be { "ops": [ ... ] } (msh patch operations)' };
  const locked = new Set([id, ...ancestors(graph, id)]);
  const ops: PatchOp[] = [];
  for (const raw of list as PatchOp[]) {
    if (!raw || typeof raw !== "object" || !PLAN_OPS.has(raw.op)) return { error: `a planner may only add, replace, remove or rewire nodes: ${JSON.stringify(raw)}` };
    const target = (raw as { id?: string }).id;
    if (!target) return { error: `operation without an id: ${JSON.stringify(raw)}` };
    if (locked.has(target)) return { error: `a planner cannot change itself or the nodes before it (${target})` };
    ops.push(raw.op === "add" && target in graph.nodes ? { op: "replace", id: target, node: raw.node } : raw);
  }
  try {
    applyPatch(graph, ops);
  } catch (e) {
    if (e instanceof PatchError) return { error: `the planned graph is not valid: ${e.message}` };
    throw e;
  }
  return { ops };
}

/** 이미 반영한 수정안은 현재 그래프에 두 번 적용하지 않는다 (예: 노드 삭제). */
export function unappliedPlanHash(graph: GraphSpec, id: string, result: unknown): string | null {
  const hash = sha256(JSON.stringify(result));
  return graph.planned?.[id] === hash ? null : hash;
}

export interface Reshape {
  /** 이 수정이 실패하면 다시 시도하지 않도록 기억할 열쇠. */
  key: string;
  ops: PatchOp[];
  /** 처음 펼치려던 템플릿이 실패하면 그 노드를 실패로 표시한다. */
  failNode?: string;
}

export function describeCondition(cond: Condition): string {
  const where = `${cond.from}${cond.path ? `.${cond.path}` : ""}`;
  if ("equals" in cond) return `${where} == ${JSON.stringify(cond.equals)}`;
  if ("notEquals" in cond) return `${where} != ${JSON.stringify(cond.notEquals)}`;
  if (Array.isArray(cond.in)) return `${where} in ${JSON.stringify(cond.in)}`;
  return `${where} is set`;
}

/**
 * 지금 적용할 모양 변경 하나 (없으면 null). 펼치기를 먼저, 그다음 계획 노드.
 * skip: 다시 시도하지 않을 열쇠. 기본은 이 판에서 실패가 기록된 것 (reshape-failed).
 */
export function nextReshape(state: GraphState, skip: { has(key: string): boolean } = state.failedReshapes): Reshape | { failNode?: string; key: string; reason: string } | null {
  const graph = state.graph;
  if (!graph) return null;
  const ok = (id: string) => isOk(state.nodes.get(id)?.status ?? "pending");

  // 처음 펼치기: 템플릿 노드가 기다리는 것이 모두 끝남.
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!isDynamicEach(node.each) || state.nodes.get(id)?.status !== "pending") continue;
    // {이름}이 든 need는 다른 템플릿: 그 템플릿이 먼저 펼쳐져야 같은 항목의 노드를 가리킬 수 있다.
    if (!(node.needs ?? []).every((d) => (d.includes("{") ? !(d in graph.nodes) : isDepSatisfied(graph, state.nodes, d)))) continue;
    const r = fromList(state, id, node.each.from, node.each.path);
    if ("reason" in r) return { failNode: id, key: `fail:${id}`, reason: r.reason };
    const key = `expand:${id}:${r.listHash}`;
    if (!skip.has(key)) return { key, ops: [{ op: "expand", id, ...r }], failNode: id };
  }
  // 다시 펼치기: from의 목록이 바뀜.
  for (const [id, rec] of Object.entries(graph.templates ?? {})) {
    if (!isDynamicEach(rec.node.each) || !isDepSatisfied(graph, state.nodes, rec.node.each.from)) continue;
    const r = fromList(state, id, rec.node.each.from, rec.node.each.path);
    if ("reason" in r) {
      const value = valueAt(state.nodes.get(rec.node.each.from)?.result, rec.node.each.path);
      const key = `expand-invalid:${id}:${sha256(JSON.stringify(value) ?? "undefined")}`;
      if (!skip.has(key)) return { key, reason: r.reason };
      continue;
    }
    if (r.listHash === rec.listHash) continue;
    const key = `expand:${id}:${r.listHash}`;
    if (!skip.has(key)) return { key, ops: [{ op: "expand", id, ...r }] };
  }
  // 계획 노드의 수정안.
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!node.planner || !ok(id)) continue;
    const result = state.nodes.get(id)?.result;
    if (result === undefined) continue;
    const hash = unappliedPlanHash(graph, id, result);
    if (!hash) continue;
    const key = `plan:${id}:${hash}`;
    if (skip.has(key)) continue;
    const p = planOps(graph, id, result);
    if (p.ops) return { key, ops: [...p.ops, { op: "planned", id, hash }] };
    return { key, reason: p.error ?? `cannot apply planner ops from ${id}` };
  }
  return null;
}

/** 워커가 적용할 모양 변경이 남았다 (끝난 계획 노드의 수정안, 펼칠 목록). 실패가 기록된 것은 뺀다. */
export function hasPendingReshape(state: GraphState): boolean {
  return nextReshape(state, state.failedReshapes) !== null;
}

/**
 * 워커가 지금 할 일이 있다: 적용할 모양 변경, 또는 워커가 평가할 노드.
 * 멈춘 그래프(msh stop)에는 할 일이 없다. 펼치기를 기다리는 템플릿, 목록을 다시 내는 동안 묶인 노드, budget에 멈춘 헤드리스 노드는 할 일이 아니다.
 * 단, 건너뛰기(when·전체 skipped)와 유효한 캐시 적중은 비용 없이 처리할 수 있고 budget에 닿아도 기록 전이면 한 번 돌린다.
 * 워커의 재진입, wait의 idle 판정이 이 판단을 함께 쓴다.
 */
export function hasPendingWork(state: GraphState, events: TimedEvent[], store?: Store): boolean {
  if (state.stopped) return false;
  if (hasPendingReshape(state)) return true;
  const graph = state.graph;
  if (!graph) return false;
  const halted = graph.budget !== undefined && overBudget(graph.budget, budgetUse(events)) !== null && budgetRecorded(events);
  return launchable(state).some((id) => {
    const node = graph.nodes[id]!;
    if (isDynamicEach(node.each) || heldForList(state, id)) return false;
    if (skipReason(state, id) !== null) return true;
    const runner = resolveNodeRunner(graph, node);
    if (!(halted && runner)) return true;
    return store !== undefined && cacheLookup(store, state, id, runner).hit !== null;
  });
}

/** 마지막 plan 또는 budget 변경 뒤에 budget 도달이 이미 기록됐다 (워커는 한 번만 알린다). */
export function budgetRecorded(events: TimedEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "budget") return true;
    if (e.type === "plan" || (e.type === "patch" && e.ops.some((o) => o.op === "budget"))) return false;
  }
  return false;
}

/**
 * 펼친 노드와 그 템플릿을 기다리는 노드는, 목록을 내는 노드가 다시 도는 동안 기다린다.
 * 그러지 않으면 새 목록이 나오기 전에 옛 목록의 노드가 돌고, 합치는 노드가 옛 목록으로 끝나 버린다.
 */
export function heldForList(state: GraphState, id: string): string | null {
  for (const rec of Object.values(state.graph?.templates ?? {})) {
    if (!isDynamicEach(rec.node.each)) continue;
    const from = rec.node.each.from;
    if (isOk(state.nodes.get(from)?.status ?? "pending")) continue;
    if (rec.instances.includes(id) || rec.waiters.includes(id)) return from;
  }
  return null;
}

function fromList(state: GraphState, id: string, from: string, path?: string): { entries: Record<string, string>[]; listHash: string } | { reason: string } {
  const value = valueAt(state.nodes.get(from)?.result, path);
  const entries = listEntries(value);
  if (typeof entries === "string") return { reason: `cannot expand ${id}: ${from}${path ? `.${path}` : ""} ${entries}` };
  return { entries, listHash: sha256(JSON.stringify(entries)) };
}
