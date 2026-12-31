import { describeSchema, schemaProblems } from "./result-schema.js";
import type { NodeSpec } from "./types.js";

/** 계획 노드가 결과로 낼 것 (result를 따로 적지 않았을 때). */
export const PLAN_RESULT =
  '{ "ops": [ ... ] } — changes to the rest of the graph, as msh patch operations: ' +
  '{ "op": "add", "id": "<new-id>", "node": { "agent": "..." | "run": "...", "needs": [...], ... } }, ' +
  '{ "op": "replace", "id": "...", "node": {...} }, { "op": "remove", "id": "..." }, { "op": "rewire", "id": "...", "needs": [...] }. ' +
  "You cannot change this node or the nodes before it. Node ids: lowercase letters, digits, - and _.";

type Declares = Pick<NodeSpec, "result" | "planner">;

/** 노드가 남겨야 할 결과의 설명 (없으면 결과를 요구하지 않는다). */
export function resultSpec(node: Declares): string | undefined {
  if (node.result && typeof node.result !== "string") return describeSchema(node.result);
  return node.result || (node.planner ? PLAN_RESULT : undefined);
}

const SHOWN = 5;

/**
 * 노드가 낸 결과를 받을 수 없는 이유. 받을 수 있으면 undefined.
 * 글로 적은 result는 있는지만 보고, JSON Schema로 적은 것은 거기 맞는지도 본다. 결과를 받는 곳(msh done, 실행, 캐시)은 모두 이것으로 판단한다.
 */
export function resultProblem(node: Declares, result: unknown): string | undefined {
  if (resultSpec(node) === undefined) return undefined;
  if (result === undefined) return "no result was handed over";
  if (!node.result || typeof node.result === "string") return undefined;
  const wrong = schemaProblems(node.result, result);
  if (wrong.length === 0) return undefined;
  const more = wrong.length > SHOWN ? [`... and ${wrong.length - SHOWN} more`] : [];
  return ["the result does not match its schema:", ...[...wrong.slice(0, SHOWN), ...more].map((line) => `- ${line}`)].join("\n");
}
