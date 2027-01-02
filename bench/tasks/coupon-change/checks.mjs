/** feature의 검사에서, 쿠폰과 줄 할인이 함께 있는 것만 새 규칙으로 바꾼다. 예상값은 손으로 계산했다. */
import assert from "node:assert/strict";
import * as was from "../feature/checks.mjs";
import { eq, line, pick, refuses, row, rule, shop } from "../feature/checks.mjs";

export const { before, files } = was;

export const pricing = {
  ...was.pricing,
  "gives equal fractions to the earlier line": ({ totals }) => eq(totals({ lines: [line("mug", 1), line("mug", 1)], coupon: 1 }).lines.map((l) => l.coupon), [1, 0]),
  // 사과 698, 빵 525, 머그 3330(할인). 쿠폰 500: 285.36, 214.64
  "shares after line discounts": ({ totals }) => {
    const t = totals({ lines: [line("apple", 2), line("mug", 2, 10), line("bread", 1)], coupon: 500 });
    eq(pick(t), [[0, 285, 413, 29], [370, 0, 3330, 633], [0, 215, 310, 22]]);
    eq([t.discount, t.coupon, t.net, t.tax], [370, 500, 4053, 684]);
  },
};

export const discounts = {
  ...was.discounts,
  "saves discounts and coupons": ({ run }) => eq(shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00").data(), { version: 2, orders: [{ id: 1, date: "2027-01-05", lines: [line("mug", 2, 10), line("apple", 2)], coupon: 500 }] }),
  // 3330, 698 - 500 = 198. 세금 632.7, 13.86
  "prints them on the invoice": ({ run }) => assert.equal(shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00").run("show 1"), [
    row("Invoice 1", "2027-01-05"), rule, row("2 x Stoneware mug", "37.00"), row("  less 10%", "-3.70"), row("2 x Apples, 1 kg", "6.98"), rule,
    row("Coupon", "-5.00"), row("Net", "35.28"), row("Tax", "6.47"), row("Total", "41.75")].join("\n")),
  "refuses a coupon that is too large after discounts": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:1:50% bread:1 --coupon 5.25");
    refuses(s, "add 2027-01-05 mug:1:50% bread:1 --coupon 5.26", "the coupon is larger than the order");
    refuses(s, "add 2027-01-05 mug:1:50% --coupon 0.01", "the coupon is larger than the order");
  },
};

export const returns = {
  ...was.returns,
  "prints a return": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00", "return 1 2027-02-01 mug:2", "return 1 2027-02-02 apple:2");
    assert.equal(s.run("show 2"), [row("Return 2 for order 1", "2027-02-01"), rule, row("2 x Stoneware mug", "-37.00"), row("  less 10%", "3.70"), rule, row("Net", "-33.30"), row("Tax", "-6.33"), row("Total", "-39.63")].join("\n"));
    assert.equal(s.run("show 3"), [row("Return 3 for order 1", "2027-02-02"), rule, row("2 x Apples, 1 kg", "-6.98"), rule, row("Coupon", "5.00"), row("Net", "-1.98"), row("Tax", "-0.14"), row("Total", "-2.12")].join("\n"));
  },
};

export const reports = {
  ...was.reports,
  "counts discounts and coupons": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00");
    assert.equal(s.run("months"), "2027-01  1 orders  35.28 net  6.47 tax");
    assert.equal(s.run("products"), "mug  2  33.30\napple  2  1.98");
  },
};
