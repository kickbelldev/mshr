import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.mjs";

test("adds $5 shipping below $50", () => {
  assert.equal(total([{ price: 10, count: 1 }]), 15);
});

test("adds the price once for each item in the count", () => {
  assert.equal(total([{ price: 20, count: 3 }]), 60);
});
