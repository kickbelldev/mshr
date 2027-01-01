import assert from "node:assert/strict";
const list = (n) => Array.from({ length: n }, (_, i) => i + 1);

export const paginate = {
  // 빈 목록이 0쪽인지 1쪽인지는 부탁에도 코드에도 없어 보지 않는다.
  "counts pages": ({ paginate: p }) => assert.deepEqual([1, 2, 3, 4, 40, 41].map((n) => p(list(n), { size: 2 }).pages), [1, 1, 2, 2, 20, 21]),
  "ends at a full last page": ({ paginate: p }) => assert.equal(p(list(40), { page: 2 }).next, null),
  "leads back from past the end": ({ paginate: p }) => assert.deepEqual([p(list(4), { page: 3, size: 2 }).previous, p(list(5), { page: 7, size: 2 }).previous], [2, 3]),
  "has no neighbours in an empty list": ({ paginate: p }) => assert.deepEqual([p([], {}).next, p([], {}).previous], [null, null]),
  "keeps the rest": ({ paginate: p }) => { assert.deepEqual(p(list(5), { page: 2, size: 2 }), { items: [3, 4], total: 5, pages: 3, next: 3, previous: 1 }); assert.throws(() => p([], { page: 0 }), RangeError); },
};
