import type { NodeSpec } from "./types.js";

/**
 * agent 노드의 결과를 언제까지 다시 쓰나(maxAge). 웹 조사처럼 지시문과 파일이 그대로여도 시간이 지나면 답이 달라지는 일에 적는다.
 *
 * 기간이 지나도 아직 끝나지 않은 실행에서는 그대로 쓴다: 멈췄거나 실패한 실행을 이어 갈 때마다 조사를 되풀이하지 않게.
 * 어느 결과가 그런 것인지는 state.ts의 inUse가 정한다.
 */
export const MAX_AGE = /^[1-9][0-9]*[mhd]$/;

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** 지난 시간을 가장 큰 단위 하나로. */
function spoken(ms: number): string {
  const [unit, size] = ms >= 2 * UNIT_MS.d! ? ["days", UNIT_MS.d!] : ms >= 2 * UNIT_MS.h! ? ["hours", UNIT_MS.h!] : ["minutes", UNIT_MS.m!];
  return `${Math.floor(ms / size)} ${unit}`;
}

/** made에 낸 결과가 maxAge를 넘겼으면 그 이유. */
export function overAge(node: Pick<NodeSpec, "maxAge">, made: string | undefined, now = Date.now()): string | undefined {
  if (node.maxAge === undefined || made === undefined) return undefined;
  const age = now - Date.parse(made);
  return age > Number.parseInt(node.maxAge, 10) * UNIT_MS[node.maxAge.at(-1)!]! ? `its result is ${spoken(age)} old (maxAge: ${node.maxAge})` : undefined;
}
