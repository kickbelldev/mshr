/** 태스크를 다시 돌리기 전에 보일 것: 이미 했거나 하고 있는 나머지가 어떻게 되는지. */
import type { RerunImpact } from "@mshr/core";
import { say } from "../../lib/words.js";

/** 이보다 많으면 나머지는 몇 개인지만 적는다. */
const ROWS_MAX = 5;

/** ids를 다시 돌릴지 묻는 창. more: 줄로 적지 않은 것이 몇 개인지. kept: 지금 결과를 그대로 쓰는 것이 몇 개인지. */
export interface Weighed<Row> {
  ids: string[]; title: string;
  groups: { label: string; rows: Row[]; more?: string }[];
  kept?: string;
}

/** 다시 돌리라고 한 것 말고는 달라지는 것이 없으면 물을 것도 없다. */
export function weighed<Row extends { title: string }>(ids: string[], impact: RerunImpact, rows: (ids: string[]) => Row[]): Weighed<Row> | undefined {
  const groups = ([
    [say("Asks for your approval again"), impact.asks],
    [say("Runs again"), impact.again],
    [say("Runs again if a result before it changes"), impact.maybe],
  ] as const).flatMap(([label, all]) => {
    if (!all.length) return [];
    const more = all.length - ROWS_MAX;
    return [{ label, rows: rows(all.slice(0, ROWS_MAX)), ...(more > 0 ? { more: say("and {n} more", { n: more }) } : {}) }];
  });
  if (!groups.length) return undefined;
  const one = ids.length === 1 ? rows(ids)[0]?.title ?? ids[0]! : undefined;
  return {
    ids, groups, title: one ? say("Run “{task}” again?", { task: one }) : say("Run {n} tasks again?", { n: ids.length }),
    ...(impact.kept.length ? { kept: say("Results kept as they are: {n}", { n: impact.kept.length }) } : {}),
  };
}
