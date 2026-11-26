import type { GraphSpec, NodeKind, NodeSpec } from "./types.js";

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export interface ValidationError {
  node?: string;
  message: string;
}

export function nodeKind(node: NodeSpec): NodeKind {
  return node.run !== undefined ? "run" : "agent";
}

/** 그래프 구조를 검사한다. 오류가 없으면 빈 배열. */
export function validateGraph(graph: GraphSpec): ValidationError[] {
  const errors: ValidationError[] = [];
  if (graph.version !== 1) {
    errors.push({ message: `unsupported version: ${String(graph.version)}` });
  }
  const ids = Object.keys(graph.nodes ?? {});
  for (const id of ids) {
    const node = graph.nodes[id]!;
    if (!ID_PATTERN.test(id)) errors.push({ node: id, message: "invalid node id" });
    const hasRun = typeof node.run === "string";
    const hasAgent = typeof node.agent === "string";
    if (hasRun === hasAgent) {
      errors.push({ node: id, message: "node must have exactly one of `run` or `agent`" });
    }
    for (const dep of node.needs ?? []) {
      if (!(dep in graph.nodes)) errors.push({ node: id, message: `unknown dependency: ${dep}` });
      if (dep === id) errors.push({ node: id, message: "node depends on itself" });
    }
  }
  const cycle = findCycle(graph);
  if (cycle) errors.push({ message: `cycle: ${cycle.join(" -> ")}` });
  return errors;
}

/** 사이클이 있으면 그 경로를, 없으면 null. 알 수 없는 의존은 무시한다. */
export function findCycle(graph: GraphSpec): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (id: string): string[] | null => {
    const s = state.get(id);
    if (s === "done") return null;
    if (s === "visiting") return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, "visiting");
    stack.push(id);
    for (const dep of graph.nodes[id]?.needs ?? []) {
      if (!(dep in graph.nodes)) continue;
      const found = visit(dep);
      if (found) return found;
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };

  for (const id of Object.keys(graph.nodes)) {
    const found = visit(id);
    if (found) return found;
  }
  return null;
}
