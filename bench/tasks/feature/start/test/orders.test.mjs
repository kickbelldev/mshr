import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../src/cli.mjs";
import { totals } from "../src/pricing.mjs";

const file = () => join(mkdtempSync(join(tmpdir(), "orders-")), "data.json");

test("works out tax per line", () => {
  const { net, tax, total } = totals({ lines: [{ sku: "apple", quantity: 2 }, { sku: "mug", quantity: 1 }] });
  assert.deepEqual([net, tax, total], [2548, 49 + 352, 2949]);
});

test("adds and shows an order", () => {
  const f = file();
  assert.equal(run([f, "add", "2027-01-05", "bread:1", "stamp:3"]), "added order 1");
  assert.equal(run([f, "show", "1"]), [
    "Invoice 1                         2027-01-05",
    "--------------------------------------------",
    "1 x Sourdough bread                     5.25",
    "3 x Postage stamp                       3.60",
    "--------------------------------------------",
    "Net                                     8.85",
    "Tax                                     0.37",
    "Total                                   9.22",
  ].join("\n"));
});

test("reports per month and product", () => {
  const f = file();
  run([f, "add", "2027-02-01", "mug:1"]);
  run([f, "add", "2027-01-05", "bread:2"]);
  run([f, "add", "2027-01-09", "bread:1", "mug:1"]);
  assert.equal(run([f, "months"]), "2027-01  2 orders  34.25 net  4.63 tax\n2027-02  1 orders  18.50 net  3.52 tax");
  assert.equal(run([f, "products"]), "mug  2  37.00\nbread  3  15.75");
});

test("explains wrong input", () => {
  assert.throws(() => run([file(), "add", "2027-01-05", "pear:1"]), /unknown product: pear/);
  assert.throws(() => run([file(), "show", "4"]), /no order 4/);
});
