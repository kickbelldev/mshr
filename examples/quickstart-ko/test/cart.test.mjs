import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.mjs";

test("5만 원 미만이면 배송비 3천 원을 더한다", () => {
  assert.equal(total([{ price: 10_000, count: 1 }]), 13_000);
});

test("같은 상품을 여러 개 담으면 개수만큼 더한다", () => {
  assert.equal(total([{ price: 20_000, count: 3 }]), 60_000);
});
