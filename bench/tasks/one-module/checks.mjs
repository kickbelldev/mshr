/** six-modules의 검사에서 duration의 바뀐 규칙만 바꾼다. 나머지 모듈은 그대로 맞아야 한다. */
import assert from "node:assert/strict";
import * as was from "../six-modules/checks.mjs";

export const { cron, csv, patch, range, template } = was;

const DAY = 86400000;
const { "refuses wrong order and repeats": _, ...same } = was.duration;
export const duration = {
  ...same,
  "takes any order but no repeats": ({ parse }) => {
    assert.deepEqual(["30m1h", "5s 1w", "-1ms 2s"].map(parse), [5400000, 604805000, -2001]);
    for (const t of ["1h2h", "1h 5m 1h", "1ms 1ms"]) assert.throws(() => parse(t), TypeError);
  },
  "formats two parts by default": ({ format }) => assert.deepEqual([format(5400000), format(90061000), format(1500), format(14 * DAY)], ["1h 30m", "1d 1h", "1s 500ms", "2w"]),
  "uses weeks": ({ format }) => assert.deepEqual([format(8 * DAY), format(7 * DAY - 1), format(-15.5 * DAY), format(7 * DAY + 3600000), format(10.5 * DAY, { parts: 1 }), format(10 * DAY + 3600000, { parts: 3 })], ["1w 1d", "1w", "-2w 2d", "1w", "2w", "1w 3d 1h"]),
};
