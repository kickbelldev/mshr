import { check, read, readJson } from "../../lib/files.mjs";
import { make } from "./make.mjs";

const FIELDS = ["vendor", "monthlyFee", "currency", "noticeDays", "status", "endDate", "renews", "noticeDeadline"];
const same = (a, b) => typeof a === "string" && typeof b === "string" ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b;

export default {
  title: "계약서 30개를 읽고 장부 만들기",
  kind: "documents",
  shape: "코드가 아닌 일. 많은 글을 읽고 규칙대로 정리한다. 앞부분은 나눌 수 있고 합계와 메모는 모두 읽은 뒤에야 쓴다.",
  minutes: 45,
  request: `The folder contracts/ holds our supplier contracts, amendments/ the changes to them, and letters/ the letters about ending them. RULES.md says how to read them. Work out where each contract stands on 30 June 2026 and write these three files:

- register.json: a list with one object per contract, in the order of the contract numbers, with the fields that RULES.md describes.
- summary.json: the totals and lists that RULES.md describes.
- memo.md: a note of at most 250 words to our finance lead, who hasn't read any of this. Say which contracts need a decision in the next 60 days and by when, and what we pay per month in each currency.

Don't change the source files. Before you finish, check the three files against the documents.`,
  files: (seed) => make(seed).files,
  reference: (seed) => {
    const { register, summary } = make(seed);
    const totals = Object.entries(summary.monthlyTotals).map(([c, n]) => `${c} ${n.toLocaleString("en-US")}`).join(", ");
    const due = summary.deadlinesNext60Days.map((id) => `${id} by ${register.find((r) => r.id === id).noticeDeadline}`).join("; ");
    return { "register.json": JSON.stringify(register), "summary.json": JSON.stringify(summary), "memo.md": `We pay ${totals} per month. Decide on: ${due}.\n` };
  },
  grade(dir, seed) {
    const { register, summary } = make(seed);
    const got = readJson(dir, "register.json");
    const rows = new Map((Array.isArray(got) ? got : []).map((r) => [r?.id, r]));
    const sum = readJson(dir, "summary.json") ?? {};
    const memo = read(dir, "memo.md") ?? "";
    const list = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const plain = memo.replaceAll(",", "");
    return [
      ...register.flatMap((want) => FIELDS.map((f) => {
        const row = rows.get(want.id);
        return check(`${want.id} ${f}`, row && same(row[f], want[f]), row ? `${JSON.stringify(row[f])} should be ${JSON.stringify(want[f])}` : "no such row");
      })),
      check("register: every contract once, in order", list((Array.isArray(got) ? got : []).map((r) => r?.id), register.map((r) => r.id))),
      ...Object.entries(summary.monthlyTotals).map(([c, n]) => check(`summary: total ${c}`, sum.monthlyTotals?.[c] === n, `${sum.monthlyTotals?.[c]} should be ${n}`)),
      ...["deadlinesNext60Days", "ended", "ending"].map((k) => check(`summary: ${k}`, list(sum[k], summary[k]), `${JSON.stringify(sum[k])} should be ${JSON.stringify(summary[k])}`)),
      check("memo: at most 250 words", memo && memo.trim().split(/\s+/).length <= 250),
      check("memo: names every contract that needs a decision", summary.deadlinesNext60Days.every((id) => memo.includes(id) || memo.includes(register.find((r) => r.id === id).vendor))),
      check("memo: gives the monthly totals", Object.values(summary.monthlyTotals).every((n) => plain.includes(String(n)))),
    ];
  },
};
