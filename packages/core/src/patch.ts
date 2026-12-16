import { runnerName } from "./runners.js";
import { randomUUID } from "node:crypto";
import { decide } from "./assign.js";
import { descendants, expandReviews, expandTemplates, instantiate, isDynamicEach, validateGraph, type ValidationError } from "./graph.js";
import type { Event } from "./events.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { GraphSpec, NodeSpec, PatchOp, TemplateRecord } from "./types.js";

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
  /** 담당이 바뀐 노드 (claim 중이면 풀린다). */
  assigned: string[];
}

/** 수정 연산을 그래프에 적용한다. 결과가 유효하지 않으면 PatchError. 원본은 바꾸지 않는다. */
export function applyPatch(graph: GraphSpec, ops: PatchOp[]): PatchResult {
  const nodes = structuredClone(graph.nodes);
  const teams = structuredClone(graph.teams ?? {});
  const templates = structuredClone(graph.templates ?? {});
  const planned = { ...(graph.planned ?? {}) };
  let budget = graph.budget;
  const assigned: string[] = [];
  const errors: ValidationError[] = [];
  const touched = new Set<string>();
  const removed: string[] = [];

  for (const op of ops) {
    if (op.op === "budget") {
      budget = op.budget === null ? undefined : structuredClone(op.budget);
      continue;
    }
    if (op.op === "team") {
      if (op.team === null) {
        delete teams[op.name];
        for (const node of Object.values(nodes)) {
          if (node.team === op.name) {
            delete node.team;
            delete node.role;
          }
        }
      } else teams[op.name] = structuredClone(op.team);
      continue;
    }
    if (op.op === "expand") {
      expand(op, nodes, templates, touched, removed, errors);
      continue;
    }
    if (op.op === "planned") {
      planned[op.id] = op.hash;
      continue;
    }
    const exists = op.id in nodes;
    switch (op.op) {
      case "assign": {
        const node = nodes[op.id];
        if (!node) errors.push({ node: op.id, message: "no such node" });
        else if (node.agent === undefined) errors.push({ node: op.id, message: "only agent nodes can be assigned" });
        else {
          if (op.team === null) delete node.team;
          else node.team = op.team;
          if (op.role === null || op.team === null) delete node.role;
          else if (op.role !== undefined) node.role = op.role;
          if (!op.keepClaim) assigned.push(op.id);
        }
        break;
      }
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

  let next: GraphSpec = { ...graph, nodes, teams, templates, budget };
  if (!budget) delete next.budget;
  if (Object.keys(teams).length === 0) delete next.teams;
  if (Object.keys(templates).length === 0) delete next.templates;
  if (Object.keys(planned).length > 0) next.planned = planned;
  const templated = expandTemplates(next);
  errors.push(...templated.errors);
  next = expandReviews(templated.graph);
  for (const id of Object.keys(next.nodes)) if (!(id in graph.nodes)) touched.add(id);
  errors.push(...(errors.length === 0 ? validateGraph(next) : []));
  if (errors.length > 0) throw new PatchError(errors);

  const live = [...touched].filter((id) => id in nodes);
  const reruns = ops.filter((op): op is Extract<PatchOp, { op: "rerun" }> => op.op === "rerun");
  const force = reruns.map((op) => op.id);
  const notes = Object.fromEntries(reruns.filter((op) => op.note).map((op) => [op.id, op.note!]));
  return { graph: next, reset: [...descendants(next, live)], removed, force, notes, assigned };
}

/**
 * 실행 중 템플릿을 펼친다. 처음이면 템플릿 노드를 지우고 항목마다 노드를 만든다.
 * 다시 펼치면 사라진 항목의 노드를 지우고, 새 항목을 더하고, 그대로인 항목은 건드리지 않는다 (상태와 캐시 유지).
 * 템플릿이나 이전 노드를 기다리던 노드의 needs/fixes는 새 노드 목록으로 바꾼다.
 */
function expand(
  op: Extract<PatchOp, { op: "expand" }>,
  nodes: Record<string, NodeSpec>,
  templates: Record<string, TemplateRecord>,
  touched: Set<string>,
  removed: string[],
  errors: ValidationError[],
): void {
  const record = templates[op.id];
  const spec = record?.node ?? nodes[op.id];
  if (!spec || !isDynamicEach(spec.each)) {
    errors.push({ node: op.id, message: "not a template with each.from" });
    return;
  }
  const old = record?.instances ?? [];
  const made = new Map<string, NodeSpec>();
  const positions = new Map<string, number>();
  for (const [index, entry] of op.entries.entries()) {
    const [nid, node] = instantiate(op.id, spec, entry);
    const first = positions.get(nid);
    if (first !== undefined) {
      errors.push({ node: op.id, message: `duplicate node id "${nid}" at items ${first} and ${index + 1}; use a unique field or {index} in the template id` });
      return;
    }
    positions.set(nid, index + 1);
    if (nid in nodes && !old.includes(nid)) {
      errors.push({ node: nid, message: `expanding ${op.id} would overwrite an existing node` });
      return;
    }
    made.set(nid, node);
  }
  const fresh = [...made.keys()];
  const replaced = new Set([op.id, ...old]);
  delete nodes[op.id];
  for (const id of old) {
    if (!made.has(id)) {
      delete nodes[id];
      removed.push(id);
    }
  }
  for (const [nid, node] of made) {
    if (JSON.stringify(nodes[nid]) !== JSON.stringify(node)) touched.add(nid);
    nodes[nid] = node;
  }
  // 템플릿을 기다리던 노드 (이전에 펼친 목록이 비었어도 기억해 둔 waiters로 찾는다).
  const waiters = new Set(record?.waiters ?? []);
  for (const [id, node] of Object.entries(nodes)) {
    if (isDynamicEach(node.each)) continue; // 다른 실행 중 템플릿은 자기 항목으로 채운다 (fix-{item} → fix-a)
    const refs = [...(node.needs ?? []), ...(node.fixes === undefined ? [] : [node.fixes].flat())];
    if (refs.some((d) => replaced.has(d))) waiters.add(id);
  }
  for (const id of [...waiters]) {
    const node = nodes[id];
    if (!node || made.has(id)) {
      waiters.delete(id);
      continue;
    }
    const needs = [...new Set([...(node.needs ?? []).filter((d) => !replaced.has(d)), ...fresh])];
    if (JSON.stringify(needs) !== JSON.stringify(node.needs ?? [])) {
      node.needs = needs;
      touched.add(id);
    }
    if (node.fixes !== undefined && [node.fixes].flat().some((d) => replaced.has(d))) {
      node.fixes = [...new Set([...[node.fixes].flat().filter((d) => !replaced.has(d)), ...fresh])];
    }
  }
  templates[op.id] = { node: structuredClone(spec), instances: fresh, listHash: op.listHash, waiters: [...waiters] };
}

/** 현재 그래프에 수정 연산을 적용하고 기록한다. 실행 중인 노드가 바뀌면 끝난 뒤 다시 평가된다. */
/** 그래프가 연산을 계산한 판(rev)에서 바뀌었다. 아무것도 기록되지 않았다. */
export class StaleGraph extends Error {
  constructor() {
    super("the graph changed since these edits were computed; nothing was recorded");
    this.name = "StaleGraph";
  }
}

/** 수정 연산을 적용한다. opts.rev: 연산을 계산한 그래프 판. 지금 판이 다르면 StaleGraph로 거절한다. */
export function patchGraph(store: Store, ops: PatchOp[], opts: { rev?: number } = {}): PatchResult {
  return store.withLock(() => {
    const state = deriveState(store.events());
    if (opts.rev !== undefined && state.rev !== opts.rev) throw new StaleGraph();
    const { result, events } = preparePatch(state, ops);
    for (const event of events) store.append(event);
    return result;
  });
}

export function preparePatch(state: GraphState, ops: PatchOp[]): { result: PatchResult; events: Event[] } {
  // 새 질문이나 교체한 질문에는 요청자가 복사한 ID를 재사용하지 않는다.
  ops = ops.map(op => (op.op === "add" || op.op === "replace") && (op.node?.askedBy || op.node?.questionId)
    ? { ...op, node: { ...op.node, questionId: randomUUID() } } : op);
  if (!state.graph) {
    // 그래프 파일 없이 msh add로 쌓아 가는 경우.
    const result = applyPatch({ version: 1, nodes: {} }, ops);
    return { result, events: [{ type: "plan", graph: result.graph }] };
  }
  const result = applyPatch(state.graph, ops);
  // 팀 기본 러너를 바꾸는 편집도 포함한다. 이미 끝난 작업과 병합 시 유지할 배정은 그대로 둔다.
  const reset = new Set(result.reset);
  const retained = new Set(ops.flatMap((op) => op.op === "assign" && op.keepClaim ? [op.id] : []));
  for (const [id, ns] of state.nodes) {
    if (ns.status !== "ready" && ns.status !== "claimed" && ns.status !== "running") continue;
    if (ns.status === "claimed" && retained.has(id)) continue;
    const before = state.graph.nodes[id]!;
    const after = result.graph.nodes[id];
    if (after && before.agent !== undefined && runnerName(state.graph, before) !== runnerName(result.graph, after)) reset.add(id);
  }
  result.reset = [...reset];
  const events: Event[] = [{ type: "patch", ops, graph: result.graph, reset: result.reset, force: result.force, notes: result.notes }];
  // 다른 팀으로 옮긴 노드의 배정을 거둔다 (patch 전 상태에서 본 token으로: 같은 잠금 안이라 그대로다).
  if (result.assigned.length) events.push(...decide(state, { type: "revoke", ids: result.assigned, reason: "reassigned" }));
  return { result, events };
}
