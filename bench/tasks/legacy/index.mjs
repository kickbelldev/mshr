import { readFileSync } from "node:fs";
import { here, moduleChecks } from "../../lib/files.mjs";
import { parcels } from "./make.mjs";
import { quote } from "./reference.mjs";
const at = here(import.meta.url);

const readme = `# Shipping quotes

The old program that worked out our shipping quotes is gone, and nobody wrote its rules down. \`examples.jsonl\` holds 300 parcels with the answers it gave, one per line: \`{ "parcel": …, "quote": … }\`.

Weight is in grams, sizes are in centimetres, \`value\` is in whole euros, \`price\` is in cents. What we remember: the price depends on the zone and on the weight or the size of the parcel, whichever counts for more. Express, membership, insurance, the season and very long parcels all play a part.

\`npm test\` compares \`quote(parcel)\` from \`src/quote.mjs\` with all examples.
`;
const test = `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { quote } from "../src/quote.mjs";

test("gives the answers of the old program", () => {
  const examples = readFileSync(new URL("../examples.jsonl", import.meta.url), "utf8").trim().split("\\n").map((line) => JSON.parse(line));
  const wrong = examples.map((e) => ({ ...e, got: quote({ ...e.parcel }) })).filter((e) => !isDeepStrictEqual(e.got, e.quote));
  assert.equal(wrong.length, 0, \`\${wrong.length} of \${examples.length} differ, for example\\n\${wrong.slice(0, 5).map((e) => JSON.stringify(e)).join("\\n")}\`);
});
`;

export default {
  title: "규칙을 모르는 옛 프로그램 되살리기",
  kind: "code",
  shape: "예시 300개에서 규칙을 알아낸다. 짐작하고 돌려 보고 틀린 것을 고치기를 되풀이한다.",
  minutes: 60,
  request: `Write src/quote.mjs so that it gives the same answers as the old program described in README.md. It should work out the answers by the program's rules, not look them up, because it will get parcels that are not in the examples. Don't change README.md, examples.jsonl or test/, and don't use packages. Before you finish, make sure that "npm test" passes.`,
  files: () => ({
    "package.json": `{ "name": "quotes", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`,
    "README.md": readme,
    "examples.jsonl": parcels(41, 300).map((parcel) => `${JSON.stringify({ parcel, quote: quote(parcel) })}\n`).join(""),
    "test/quote.test.mjs": test,
  }),
  reference: () => ({ "src/quote.mjs": readFileSync(`${at}reference.mjs`, "utf8") }),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, { quote: "src/quote.mjs" }),
};
