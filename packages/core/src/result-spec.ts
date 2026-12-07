/** 계획 노드가 결과로 낼 것 (result를 따로 적지 않았을 때). */
export const PLAN_RESULT =
  '{ "ops": [ ... ] } — changes to the rest of the graph, as msh patch operations: ' +
  '{ "op": "add", "id": "<new-id>", "node": { "agent": "..." | "run": "...", "needs": [...], ... } }, ' +
  '{ "op": "replace", "id": "...", "node": {...} }, { "op": "remove", "id": "..." }, { "op": "rewire", "id": "...", "needs": [...] }. ' +
  "You cannot change this node or the nodes before it. Node ids: lowercase letters, digits, - and _.";

/** 노드가 남겨야 할 결과의 설명 (없으면 결과를 요구하지 않는다). */
export function resultSpec(node: { result?: string; planner?: boolean }): string | undefined {
  return node.result || (node.planner ? PLAN_RESULT : undefined);
}
