import type { ResultSchema } from "./result-schema.js";
import type { NodeSpec } from "./types.js";

/**
 * 답할 쪽이 고를 안: 에이전트의 질문(talk.ts)과 승인 노드의 options.
 * 승인 노드에서 고른 안의 value는 그 노드의 result가 되어, 아래 노드의 when이 읽는다.
 */
export const OPTIONS_MAX = 6;
export const OPTION_LIMIT = 300;

/** value: 고르면 result가 되는 값. text: 사용자에게 보이는 글. */
export interface ApprovalOption {
  value: string;
  text: string;
}

/** 승인 노드에서 고를 안. 목록이면 글이 곧 값이고, 맵이면 값 → 글이다. */
export const optionsOf = ({ options }: Pick<NodeSpec, "options">): ApprovalOption[] =>
  Array.isArray(options) ? options.map((text) => ({ value: text, text })) : Object.entries(options ?? {}).map(([value, text]) => ({ value, text }));

/** 아래 노드의 each와 when이 읽을 결과의 모양. 승인 노드의 결과는 고른 안의 값이다. */
export const readableResult = (node: Pick<NodeSpec, "options" | "result">): string | ResultSchema | undefined =>
  node.options === undefined ? node.result : { enum: optionsOf(node).map((option) => option.value) };

/** options와 recommend를 잘못 적었으면 그 이유. */
export function optionsProblem(node: Pick<NodeSpec, "approve" | "options" | "recommend">): string | undefined {
  const { options, recommend } = node;
  if (options === undefined) return recommend === undefined ? undefined : "`recommend` needs `options`";
  if (node.approve === undefined) return "`options` only applies to approval nodes";
  if (!options || typeof options !== "object") return "`options` must be a list of choices, or a map of value → what the user sees";
  const list = optionsOf(node);
  if (list.length < 2 || list.length > OPTIONS_MAX) return `\`options\` needs 2 to ${OPTIONS_MAX} choices`;
  const bad = list.find(({ value, text }) => typeof text !== "string" || !value.trim() || !text.trim() || text.length > OPTION_LIMIT);
  if (bad) return typeof bad.text !== "string" ? "each of `options` must be text; put quotes around a number" : `each of \`options\` needs 1 to ${OPTION_LIMIT} characters`;
  if (new Set(list.map(({ value }) => value)).size !== list.length) return "`options` has the same choice twice";
  if (recommend !== undefined && !list.some(({ value }) => value === recommend)) return `\`recommend\` must be one of ${list.map(({ value }) => JSON.stringify(value)).join(", ")}`;
}
