import { here, moduleChecks } from "../../lib/files.mjs";
const at = here(import.meta.url);

const source = (fixed) => `/**
 * One page of a list. Pages count from 1.
 * A page past the end is empty. \`next\` and \`previous\` are page numbers, or null when there is none.
 */
export function paginate(items, { page = 1, size = 20 } = {}) {
  if (!Number.isInteger(page) || page < 1) throw new RangeError(\`page must be 1 or more: \${page}\`);
  if (!Number.isInteger(size) || size < 1) throw new RangeError(\`size must be 1 or more: \${size}\`);
  const pages = ${fixed ? "Math.ceil(items.length / size)" : "Math.floor(items.length / size) + 1"};
  const start = (page - 1) * size;
  return {
    items: items.slice(start, start + size),
    total: items.length,
    pages,
    next: page < pages ? page + 1 : null,
    previous: page > 1 ? ${fixed ? "Math.min(page - 1, pages) || null" : "page - 1"} : null,
  };
}
`;
const tests = `import assert from "node:assert/strict";
import { test } from "node:test";
import { paginate } from "../src/paginate.mjs";

const list = (n) => Array.from({ length: n }, (_, i) => i + 1);

test("first page", () => {
  assert.deepEqual(paginate(list(5), { size: 2 }), { items: [1, 2], total: 5, pages: 3, next: 2, previous: null });
});
test("last page", () => {
  assert.deepEqual(paginate(list(5), { page: 3, size: 2 }), { items: [5], total: 5, pages: 3, next: null, previous: 2 });
});
test("a list that fills its last page", () => {
  assert.deepEqual(paginate(list(4), { page: 2, size: 2 }), { items: [3, 4], total: 4, pages: 2, next: null, previous: 1 });
});
test("a page far past the end leads back to the last page", () => {
  assert.equal(paginate(list(4), { page: 9, size: 2 }).previous, 2);
});
`;

export default {
  title: "작은 버그 하나 고치기",
  kind: "code",
  shape: "한 파일의 몇 글자. 나눌 것이 없어 mshr가 더하는 비용이 그대로 보인다.",
  minutes: 15,
  request: `"npm test" fails. Find the cause and fix it in src/, without changing the tests. Before you finish, make sure that all tests pass.`,
  files: () => ({ "package.json": `{ "name": "pager", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`, "src/paginate.mjs": source(false), "test/paginate.test.mjs": tests }),
  reference: () => ({ "src/paginate.mjs": source(true) }),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, { paginate: "src/paginate.mjs" }),
};
