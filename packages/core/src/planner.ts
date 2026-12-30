import { ancestors } from "./graph.js";
import { sha256 } from "./hash.js";
import { applyPatch, PatchError } from "./patch.js";
import type { GraphSpec, PatchOp } from "./types.js";

// 계획 노드(planner)의 결과를 읽는 규칙. 언제 적용할지는 reshape.ts가 정한다.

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
