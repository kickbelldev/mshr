/** 숨겨 둔 검사. REQUEST.md에 적힌 것만 본다. 예상값은 손으로 계산했다. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const plain = (value) => JSON.parse(JSON.stringify(value)); // -0과 0, 없는 값과 undefined를 가르지 않는다
export const eq = (a, b) => assert.deepEqual(plain(a), plain(b));
const newFile = () => join(mkdtempSync(join(tmpdir(), "orders-")), "data.json");
const readData = (file) => JSON.parse(readFileSync(file, "utf8"));
export const shop = (run, ...commands) => {
  const file = newFile();
  for (const c of commands) run([file, ...c.split(" ")]);
  return { file, run: (c) => run([file, ...c.split(" ")]), data: () => readData(file) };
};
/** 틀린 명령은 그 말로 거절하고 파일을 그대로 둔다. */
export const refuses = (s, command, message) => {
  const before = existsSync(s.file) ? readFileSync(s.file, "utf8") : undefined;
  assert.throws(() => s.run(command), (e) => message === undefined || e.message.includes(message), command);
  assert.equal(existsSync(s.file) ? readFileSync(s.file, "utf8") : undefined, before, `${command} changed the file`);
};
export const row = (left, right) => left + right.padStart(44 - left.length);
export const rule = "-".repeat(44);
export const pick = (t) => t.lines.map((l) => [l.discount, l.coupon, l.net, l.tax]);
export const line = (sku, quantity, discount) => ({ sku, quantity, ...(discount ? { discount } : {}) });

export const before = {
  "prints old orders as before": ({ run }) => {
    const s = shop(run, "add 2027-02-01 mug:1", "add 2027-01-05 bread:1 stamp:3");
    assert.equal(s.run("show 2"), [row("Invoice 2", "2027-01-05"), rule, row("1 x Sourdough bread", "5.25"), row("3 x Postage stamp", "3.60"), rule, row("Net", "8.85"), row("Tax", "0.37"), row("Total", "9.22")].join("\n"));
    assert.equal(s.run("months"), "2027-01  1 orders  8.85 net  0.37 tax\n2027-02  1 orders  18.50 net  3.52 tax");
    assert.equal(s.run("products"), "mug  1  18.50\nbread  1  5.25\nstamp  3  3.60");
  },
  "keeps the old messages": ({ run }) => {
    const s = shop(run);
    refuses(s, "add 2027-01-05 pear:1", "unknown product: pear");
    refuses(s, "add 05.01.2027 mug:1", "the date must look like 2027-01-31");
    refuses(s, "add 2027-01-05 mug:0", "can't read mug:0");
    refuses(s, "show 4", "no order 4");
  },
};

export const pricing = {
  "has the new fields without discounts": ({ totals }) => {
    const t = totals({ lines: [line("apple", 2), line("mug", 1)] });
    eq([t.discount, t.coupon, t.net, t.tax, t.total], [0, 0, 2548, 401, 2949]);
    eq(pick(t), [[0, 0, 698, 49], [0, 0, 1850, 352]]);
  },
  "takes a line discount": ({ totals }) => eq(pick(totals({ lines: [line("mug", 2, 10), line("stamp", 1, 100)] })), [[370, 0, 3330, 633], [120, 0, 0, 0]]),
  "rounds the discount, not the rest": ({ totals }) => eq(pick(totals({ lines: [line("bread", 1, 10), line("apple", 1, 50)] })), [[53, 0, 472, 33], [175, 0, 174, 12]]),
  "shares a coupon by net amount": ({ totals }) => {
    // 698 + 1850 = 2548, 500 * 698 / 2548 = 136.97, 500 * 1850 / 2548 = 363.03
    const t = totals({ lines: [line("apple", 2), line("mug", 1)], coupon: 500 });
    eq(pick(t), [[0, 137, 561, 39], [0, 363, 1487, 283]]);
    eq([t.discount, t.coupon, t.net, t.tax, t.total], [0, 500, 2048, 322, 2370]);
  },
  "gives cents left to the largest fractions, not the first lines": ({ totals }) => {
    // 120, 349, 525 = 994. 100: 12.07, 35.11, 52.82
    eq(totals({ lines: [line("stamp", 1), line("apple", 1), line("bread", 1)], coupon: 100 }).lines.map((l) => l.coupon), [12, 35, 53]);
  },
  "gives equal fractions to the earlier line": ({ totals }) => {
    // 1850 and 1850 after the discount: 1 cent each half
    eq(totals({ lines: [line("mug", 2, 50), line("mug", 1)], coupon: 1 }).lines.map((l) => l.coupon), [1, 0]);
  },
  "shares after line discounts": ({ totals }) => {
    // mug 3330, candle 1299 - 100% = 0. everything goes to the mugs
    eq(pick(totals({ lines: [line("candle", 1, 100), line("mug", 2, 10)], coupon: 330 })), [[1299, 0, 0, 0], [370, 330, 3000, 570]]);
  },
  "takes a coupon as large as the order": ({ totals }) => { const t = totals({ lines: [line("apple", 1), line("mug", 1)], coupon: 2199 }); eq([t.net, t.tax, t.total, t.coupon], [0, 0, 0, 2199]); },
  "turns a full return around": ({ totals }) => {
    const sold = { id: 1, date: "2027-01-01", lines: [line("apple", 2), line("mug", 2, 10)], coupon: 500 };
    const back = { id: 2, date: "2027-01-02", returns: 1, lines: [line("apple", 2), line("mug", 2, 10)] };
    const [a, b] = [totals(sold, [sold, back]), totals(back, [sold, back])];
    eq([b.discount, b.coupon, b.net, b.tax, b.total], [-a.discount, -a.coupon, -a.net, -a.tax, -a.total]);
    eq(pick(b), pick(a).map((l) => l.map((n) => -n)));
  },
  "rounds a part and gives the last part the rest": ({ totals }) => {
    // 3 x 349 = 1047, coupon 100: net 947, tax 66. a third: 33.33, 315.67, 22
    const sold = { id: 1, date: "2027-01-01", lines: [line("apple", 3)], coupon: 100 };
    const back = [2, 3, 4].map((id) => ({ id, date: "2027-01-02", returns: 1, lines: [line("apple", 1)] }));
    eq(back.map((o) => pick(totals(o, [sold, ...back]))[0]), [[0, -33, -316, -22], [0, -33, -316, -22], [0, -34, -315, -22]]);
  },
  "rounds halves up before the sign": ({ totals }) => {
    // 2 x 525 = 1050, 5%: 53 off (52.5), net 997, tax 70. one of two: 26.5, 498.5, 35
    const sold = { id: 1, date: "2027-01-01", lines: [line("bread", 2, 5)] };
    const back = [2, 3].map((id) => ({ id, date: "2027-01-02", returns: 1, lines: [line("bread", 1, 5)] }));
    eq(back.map((o) => pick(totals(o, [sold, ...back]))[0]), [[-27, 0, -499, -35], [-26, 0, -498, -35]]);
  },
  "keeps an early part the same when more comes back later": ({ totals }) => {
    const sold = { id: 1, date: "2027-01-01", lines: [line("apple", 3)], coupon: 100 };
    const back = [2, 3].map((id, i) => ({ id, date: "2027-01-02", returns: 1, lines: [line("apple", i + 1)] }));
    eq(pick(totals(back[0], [sold, back[0]])), pick(totals(back[0], [sold, ...back])));
    eq(pick(totals(back[1], [sold, ...back]))[0], [0, -67, -631, -44]);
  },
};

export const discounts = {
  "saves discounts and coupons": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2:10% apple:1 --coupon 5.00", "add 2027-01-05 mug:1", "add 2027-01-05 --coupon 5 mug:1");
    eq(s.data(), { version: 2, orders: [
      { id: 1, date: "2027-01-05", lines: [line("mug", 2, 10), line("apple", 1)], coupon: 500 },
      { id: 2, date: "2027-01-05", lines: [line("mug", 1)] },
      { id: 3, date: "2027-01-05", lines: [line("mug", 1)], coupon: 500 }] });
  },
  "prints them on the invoice": ({ run }) => assert.equal(shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00").run("show 1"), [
    // 3330 + 698 = 4028. shares 413.36, 86.64. nets 2917, 611. tax 554, 43
    row("Invoice 1", "2027-01-05"), rule, row("2 x Stoneware mug", "37.00"), row("  less 10%", "-3.70"), row("2 x Apples, 1 kg", "6.98"), rule,
    row("Coupon", "-5.00"), row("Net", "35.28"), row("Tax", "5.97"), row("Total", "41.25")].join("\n")),
  "refuses a percent out of range": ({ run }) => ["mug:1:0%", "mug:1:101%", "mug:1:1.5%", "mug:1:10", "mug:1:-5%"].forEach((i) => refuses(shop(run), `add 2027-01-05 ${i}`)),
  "takes 1 and 100 percent": ({ run }) => eq(shop(run, "add 2027-01-05 mug:1:1% bread:1:100%").data().orders[0].lines, [line("mug", 1, 1), line("bread", 1, 100)]),
  "refuses a coupon it can't read": ({ run }) => ["0", "0.00", "abc", "-1", "5.005"].forEach((c) => refuses(shop(run), `add 2027-01-05 mug:1 --coupon ${c}`, "can't read the coupon")),
  "refuses a coupon without an amount": ({ run }) => refuses(shop(run), "add 2027-01-05 mug:1 --coupon", "can't read the coupon"),
  "refuses a coupon that is too large after discounts": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:1:50% --coupon 9.25");
    refuses(s, "add 2027-01-05 mug:1:50% --coupon 9.26", "the coupon is larger than the order");
  },
  "refuses a product listed twice": ({ run }) => refuses(shop(run), "add 2027-01-05 mug:1 bread:1 mug:2:10%", "mug is listed twice"),
};

export const returns = {
  "saves a return with the discount of its line": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2:10% bread:1");
    assert.equal(s.run("return 1 2027-02-01 mug:1 bread:1"), "added return 2 for order 1");
    eq(s.data().orders[1], { id: 2, date: "2027-02-01", returns: 1, lines: [line("mug", 1, 10), line("bread", 1)] });
    assert.equal(s.run("add 2027-02-02 mug:1"), "added order 3");
  },
  "prints a return": ({ run }) => assert.equal(shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00", "return 1 2027-02-01 mug:2").run("show 2"), [
    row("Return 2 for order 1", "2027-02-01"), rule, row("2 x Stoneware mug", "-37.00"), row("  less 10%", "3.70"), rule,
    row("Coupon", "4.13"), row("Net", "-29.17"), row("Tax", "-5.54"), row("Total", "-34.71")].join("\n")),
  "leaves out a coupon of zero": ({ run }) => assert.ok(!shop(run, "add 2027-01-05 mug:1", "return 1 2027-02-01 mug:1").run("show 2").includes("Coupon")),
  "counts earlier returns": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:3", "return 1 2027-02-01 mug:2");
    refuses(s, "return 1 2027-02-01 mug:2", "only 1 of mug can be returned");
    s.run("return 1 2027-02-02 mug:1");
    refuses(s, "return 1 2027-02-03 mug:1", "only 0 of mug can be returned");
  },
  "does not count returns of other orders": ({ run }) => assert.equal(shop(run, "add 2027-01-05 mug:1", "add 2027-01-05 mug:1", "return 1 2027-02-01 mug:1").run("return 2 2027-02-01 mug:1"), "added return 4 for order 2"),
  "refuses what was not in the order": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:1", "return 1 2027-01-06 mug:1");
    refuses(s, "return 1 2027-02-01 bread:1", "order 1 has no bread");
    refuses(s, "return 1 2027-02-01 pear:1", "order 1 has no pear");
    refuses(s, "return 2 2027-02-01 mug:1", "order 2 is a return");
    refuses(s, "return 9 2027-02-01 mug:1", "no order 9");
  },
  "refuses a product listed twice": ({ run }) => refuses(shop(run, "add 2027-01-05 mug:3"), "return 1 2027-02-01 mug:1 mug:1", "mug is listed twice"),
};

export const reports = {
  "counts discounts and coupons": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2:10% apple:2 --coupon 5.00");
    assert.equal(s.run("months"), "2027-01  1 orders  35.28 net  5.97 tax");
    assert.equal(s.run("products"), "mug  2  29.17\napple  2  6.11");
  },
  "puts a return in its own month and not among the orders": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:2 bread:1", "return 1 2027-02-01 mug:1");
    assert.equal(s.run("months"), "2027-01  1 orders  42.25 net  7.40 tax\n2027-02  0 orders  -18.50 net  -3.52 tax");
    assert.equal(s.run("products"), "mug  1  18.50\nbread  1  5.25");
  },
  "lists what came back completely": ({ run }) => {
    const s = shop(run, "add 2027-01-05 mug:1", "return 1 2027-01-06 mug:1", "add 2027-01-07 bread:1");
    assert.equal(s.run("products"), "bread  1  5.25\nmug  0  0.00");
    assert.equal(s.run("months"), "2027-01  2 orders  5.25 net  0.37 tax");
  },
};

const old = { version: 1, orders: [{ id: 1, date: "2027-01-05", lines: [line("apple", 1), line("mug", 1), line("apple", 2)] }] };
const oldFile = () => { const file = newFile(); writeFileSync(file, JSON.stringify(old)); return file; };

export const files = {
  "reads version 1 and adds up repeated products": ({ run }) => assert.equal(run([oldFile(), "show", "1"]), [
    row("Invoice 1", "2027-01-05"), rule, row("3 x Apples, 1 kg", "10.47"), row("1 x Stoneware mug", "18.50"), rule, row("Net", "28.97"), row("Tax", "4.25"), row("Total", "33.22")].join("\n")),
  "only reading leaves the file alone": ({ run }) => { const file = oldFile(); run([file, "show", "1"]); run([file, "months"]); eq(readData(file), old); },
  "saves it as version 2": ({ run }) => {
    const file = oldFile();
    run([file, "return", "1", "2027-01-06", "apple:3"]);
    const data = readData(file);
    assert.equal(data.version, 2);
    eq(data.orders[1], { id: 2, date: "2027-01-06", returns: 1, lines: [line("apple", 3)] });
  },
  "refuses other versions": ({ run }) => { const file = newFile(); writeFileSync(file, '{"version":3,"orders":[]}'); assert.throws(() => run([file, "months"]), /unsupported data version: 3/); },
  "explains the new commands": ({ run }) => assert.throws(() => run([newFile()]), (e) => /--coupon/.test(e.message) && /\breturn\b/.test(e.message) && /%/.test(e.message)),
};
