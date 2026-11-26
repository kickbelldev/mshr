import { descendants, validateGraph, type ValidationError } from "./graph.js";
import { deriveState } from "./state.js";
import type { Store } from "./store.js";
import type { GraphSpec, PatchOp } from "./types.js";

export class PatchError extends Error {
  constructor(readonly errors: ValidationError[]) {
    super(errors.map((e) => (e.node ? `[${e.node}] ${e.message}` : e.message)).join("; "));
  }
}

export interface PatchResult {
  graph: GraphSpec;
  /** 다시 평가할 노드: 추가·변경·rerun된 노드와 그 하위. */
  reset: string[];
  removed: string[];
  /** rerun 대상: 캐시를 무시하고 다시 실행한다. */
  force: string[];
  notes: Record<string, string>;
}

/** 수정 연산을 그래프에 적용한다. 결과가 유효하지 않으면 PatchError. 원본은 바꾸지 않는다. */
export function applyPatch(graph: GraphSpec, ops: PatchOp[]): PatchResult {
  const nodes = structuredClone(graph.nodes);
  const errors: ValidationError[] = [];
  const touched = new Set<string>();
  const removed: string[] = [];

  for (const op of ops) {
    const exists = op.id in nodes;
    switch (op.op) {
      case "add":
        if (exists) errors.push({ node: op.id, message: "already exists (use replace)" });
        else nodes[op.id] = structuredClone(op.node);
        touched.add(op.id);
        break;
      case "replace":
        if (!exists) errors.push({ node: op.id, message: "no such node" });
        else nodes[op.id] = structuredClone(op.node);
        touched.add(op.id);
        break;
      case "rewire":
        if (!exists) errors.push({ node: op.id, message: "no such node" });
        else nodes[op.id] = { ...nodes[op.id], needs: [...op.needs] };
        touched.add(op.id);
        break;
      case "remove":
        if (!exists) errors.push({ node: op.id, message: "no such node" });
        else delete nodes[op.id];
        removed.push(op.id);
        break;
      case "rerun":
        if (!exists) errors.push({ node: op.id, message: "no such node" });
        touched.add(op.id);
        break;
      default:
        errors.push({ message: `unknown op: ${JSON.stringify(op)}` });
    }
  }

  const next: GraphSpec = { ...graph, nodes };
  errors.push(...(errors.length === 0 ? validateGraph(next) : []));
  if (errors.length > 0) throw new PatchError(errors);

  const live = [...touched].filter((id) => id in nodes);
  const reruns = ops.filter((op): op is Extract<PatchOp, { op: "rerun" }> => op.op === "rerun");
  const force = reruns.map((op) => op.id);
  const notes = Object.fromEntries(reruns.filter((op) => op.note).map((op) => [op.id, op.note!]));
  return { graph: next, reset: [...descendants(next, live)], removed, force, notes };
}

/** 현재 그래프에 수정 연산을 적용하고 기록한다. 실행 중인 노드가 바뀌면 끝난 뒤 다시 평가된다. */
export function patchGraph(store: Store, ops: PatchOp[]): PatchResult {
  const state = deriveState(store.events());
  if (!state.graph) {
    // 그래프 파일 없이 msh add로 쌓아 가는 경우.
    const result = applyPatch({ version: 1, nodes: {} }, ops);
    store.append({ type: "plan", graph: result.graph });
    return result;
  }
  const result = applyPatch(state.graph, ops);
  store.append({ type: "patch", ops, graph: result.graph, reset: result.reset, force: result.force, notes: result.notes });
  return result;
}
