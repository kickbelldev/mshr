/** 씨앗으로 계약서, 변경서, 편지와 그 정답을 만든다. 정답은 글이 아니라 글을 만든 값에서 계산한다. */
import { random } from "../../lib/random.mjs";

const DAY = 86400000;
const AS_OF = Date.UTC(2026, 5, 30);
const COUNT = 30;
const VENDORS = ["Aldermoor Cleaning", "Brightwell Telecom", "Calder Security", "Dunmore Logistics", "Eastgate Catering", "Fenwick Software", "Garrow Plant Hire", "Hollin Water", "Inverley Print", "Jessop Waste", "Kestrel Data", "Larkfield Energy", "Maplin Fleet", "Northby Archives", "Orrell Training", "Pemberton Lifts", "Quarrie Glass", "Redmire Insurance", "Selby Uniforms", "Thornbury Labs", "Ulverton Signs", "Verwood Gardens", "Wexcombe Payroll", "Yarrow Translation", "Ashby Courier", "Birkdale Networks", "Corsham Studios", "Denholm Roofing", "Elstow Recruiting", "Farley Analytics"];
const SUFFIX = ["Ltd", "GmbH", "Inc.", "BV", "LLP"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MONEY = { EUR: "euros", USD: "US dollars", GBP: "pounds sterling" };

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addMonths = (t, n) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()); };
const comma = (n) => n.toLocaleString("en-US");
function words(n) {
  if (n < 20) return SMALL[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${SMALL[n % 10]}` : "");
  if (n < 1000) return `${SMALL[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${words(n % 100)}` : ""}`;
  return `${words(Math.floor(n / 1000))} thousand${n % 1000 ? `${n % 1000 < 100 ? " and" : ""} ${words(n % 1000)}` : ""}`;
}

const RULES = `# How to read the contracts

Everything is worked out for 30 June 2026, called "the day" below.

## Terms

- The first term begins on the start date. Its last day is the day before the same date after the agreed number of months: a term of 12 months from 1 March 2025 ends on 28 February 2026.
- If the contract renews by itself, renewal terms of the agreed length follow without a gap, one after another.
- The last day for giving notice is the last day of the term minus the notice period in days: for a term that ends on 31 December and a period of 30 days it is 1 December.

## Amendments

- An amendment counts only if both sides signed it and its effective date is not after the day.
- It changes only what it names. If two of them change the same thing, the one with the later effective date holds.

## Letters

- A letter ending a contract counts from the day we or the supplier **received** it. If that is not after the last day for giving notice of the term then running, the contract ends with that term. If it is later, one more renewal term follows and the contract ends with that one. Use the notice period that was in force on the day the letter was received.
- A letter that was withdrawn doesn't count.

## register.json

One object per contract:

- \`id\`: the contract number, such as \`"C-1001"\`.
- \`vendor\`: the supplier's full name on the day, as written in the documents.
- \`monthlyFee\`: a number, what we pay for one month. \`currency\`: \`"EUR"\`, \`"USD"\` or \`"GBP"\`.
- \`noticeDays\`: a number.
- \`status\`: \`"active"\` if a term is running on the day, otherwise \`"ended"\`.
- \`endDate\`: the last day of the term that is running on the day, as \`YYYY-MM-DD\`. For an ended contract, the last day of its last term. If a letter that came too late adds one more term, give the end of the term that is running on the day, not of the added one.
- \`renews\`: \`true\` if another term will follow the running one, otherwise \`false\`.
- \`noticeDeadline\`: the last day for giving notice of the running term, as \`YYYY-MM-DD\`. \`null\` if the contract has ended, doesn't renew, or a letter that counts has been received.

For ended contracts give the vendor, fee, currency and notice period that were in force on their last day.

## summary.json

- \`monthlyTotals\`: an object with the sum of the monthly fees of all active contracts for each currency that occurs, such as \`{ "EUR": 1200 }\`.
- \`deadlinesNext60Days\`: the numbers of the contracts whose \`noticeDeadline\` is from 30 June to 29 August 2026, both included, earliest deadline first, then by number.
- \`ending\`: the numbers of the active contracts that will end for good with the running term (\`renews\` is \`false\`), by number.
- \`ended\`: the numbers of the ended contracts, by number.
`;

export function make(seed) {
  const r = random(seed + 100);
  const files = { "RULES.md": RULES };
  const date = (t) => {
    const d = new Date(t);
    return r.pick([iso(t), `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}`, `${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`]);
  };
  const number = (n) => r.pick([String(n), `${words(n)} (${n})`, words(n)]);
  const span = (m) => (m % 12 === 0 && r.chance(0.6) ? (m === 12 ? "one year" : `${words(m / 12)} years`) : `${number(m)} months`);
  const fee = (n, c) => r.pick([
    `a monthly fee of ${c} ${comma(n)}`,
    `${words(n)} ${MONEY[c]} (${c} ${comma(n)}) for each calendar month`,
    `a yearly fee of ${c} ${comma(n * 12)}, paid in twelve equal monthly instalments`,
    `${c} ${comma(n * 3)} per quarter, invoiced in advance`,
  ]);

  const contracts = r.shuffle(VENDORS).slice(0, COUNT).map((name, i) => {
    const c = { id: `C-${1001 + i}`, vendor: `${name} ${r.pick(SUFFIX)}`, fee: r.int(9, 190) * 20, currency: r.pick(["EUR", "EUR", "USD", "GBP"]), notice: r.pick([30, 45, 60, 90, 120]), term: r.pick([12, 12, 24, 36, 18]), renewal: r.pick([12, 12, 12, 6, 24, 0]), changes: [] };
    // 첫 기간이 그날 앞뒤로 흩어지게 시작일을 고른다. 1일부터 28일까지만 써서 달의 길이로 뜻이 갈리지 않게 한다.
    c.start = Date.UTC(2026, r.int(-34, 4), r.pick([1, 1, 1, 15, r.int(2, 28)]));
    return c;
  });

  contracts.forEach((c) => { files[`contracts/${c.id}.md`] = contractText(c, { r, date, number, span, fee }); });

  let a = 0;
  for (const c of r.shuffle(contracts).slice(0, 14)) {
    const n = r.chance(0.3) ? 2 : 1;
    const what = r.shuffle(["fee", "fee", "notice", "vendor", "stop"]);
    for (let k = 0; k < n; k++) {
      const field = n === 2 && k === 1 && r.chance(0.5) ? what[0] : what[k];
      if (field === "stop" && !c.renewal) continue;
      const late = r.chance(0.18);
      const from = late ? AS_OF + r.int(1, 90) * DAY : Math.max(c.start + 40 * DAY, AS_OF - r.int(20, 500) * DAY);
      const change = { field, from, signed: !r.chance(0.2), value: field === "fee" ? Math.round((c.fee * r.pick([0.85, 0.9, 1.1, 1.2, 1.25])) / 20) * 20 + 20 : field === "notice" ? r.pick([30, 45, 60, 90].filter((x) => x !== c.notice)) : field === "vendor" ? `${c.vendor.split(" ")[0]} ${r.pick(["Group", "Services", "Holdings", "Partners"])} ${r.pick(SUFFIX)}` : false };
      // 이미 끝난 계약을 고치는 글은 만들지 않는다.
      if (c.changes.some((x) => x.from === change.from) || (!c.renewal && from > addMonths(c.start, c.term))) continue;
      c.changes.push(change);
      files[`amendments/A-${201 + a++}.md`] = amendmentText(c, change, { r, date, number, fee });
    }
  }

  let l = 0;
  for (const c of r.shuffle(contracts.filter((x) => x.renewal)).slice(0, 8)) {
    const terms = termsOf(c);
    const term = terms.find(({ end }) => end >= AS_OF - 200 * DAY) ?? terms.at(-1);
    const notice = at(c, "notice", term.end - 60 * DAY);
    const received = Math.min(AS_OF - DAY, Math.max(term.start + 5 * DAY, term.end - notice * DAY + r.pick([-40, -12, -3, 0, 2, 9]) * DAY));
    c.letter = { received, withdrawn: r.chance(0.2) };
    const ours = r.chance(0.6);
    files[`letters/L-${301 + l++}.md`] = letterText(c, received, ours, { r, date });
    if (c.letter.withdrawn) files[`letters/L-${301 + l++}.md`] = withdrawalText(c, Math.min(AS_OF, received + r.int(3, 20) * DAY), received, ours, { date });
  }

  const register = contracts.map(standing);
  const active = register.filter((x) => x.status === "active");
  const monthlyTotals = {};
  for (const x of active) monthlyTotals[x.currency] = (monthlyTotals[x.currency] ?? 0) + x.monthlyFee;
  const summary = {
    monthlyTotals,
    deadlinesNext60Days: active.filter((x) => x.noticeDeadline && x.noticeDeadline >= "2026-06-30" && x.noticeDeadline <= "2026-08-29").sort((x, y) => x.noticeDeadline.localeCompare(y.noticeDeadline) || x.id.localeCompare(y.id)).map((x) => x.id),
    ending: active.filter((x) => !x.renews).map((x) => x.id),
    ended: register.filter((x) => x.status === "ended").map((x) => x.id),
  };
  return { files, register, summary };
}

/** 그날 그 계약에서 통하던 값. */
function at(c, field, day) {
  const list = c.changes.filter((x) => x.field === field && x.signed && x.from <= Math.min(day, AS_OF)).sort((x, y) => x.from - y.from);
  return list.length ? list.at(-1).value : { fee: c.fee, notice: c.notice, vendor: c.vendor, stop: c.renewal > 0 }[field];
}

function termsOf(c) {
  const terms = [{ start: c.start, end: addMonths(c.start, c.term) - DAY }];
  while (c.renewal && terms.at(-1).end < AS_OF) {
    const start = terms.at(-1).end + DAY;
    if (!at(c, "stop", terms.at(-1).end)) break;
    terms.push({ start, end: addMonths(start, c.renewal) - DAY });
  }
  return terms;
}

function standing(c) {
  let terms = termsOf(c);
  let lastOne = Infinity;
  const letter = c.letter && !c.letter.withdrawn ? c.letter : undefined;
  if (letter) {
    const i = terms.findIndex(({ start, end }) => letter.received >= start && letter.received <= end);
    const inTime = letter.received <= terms[i].end - at(c, "notice", letter.received) * DAY;
    lastOne = inTime ? i : i + 1;
    terms = terms.slice(0, lastOne + 1);
  }
  const term = terms.at(-1);
  const ended = term.end < AS_OF;
  const day = ended ? term.end : AS_OF;
  const renews = !ended && at(c, "stop", AS_OF) && terms.length - 1 < lastOne;
  const noticeDays = at(c, "notice", day);
  return {
    id: c.id, vendor: at(c, "vendor", day), monthlyFee: at(c, "fee", day), currency: c.currency, noticeDays,
    status: ended ? "ended" : "active", endDate: iso(term.end), renews,
    noticeDeadline: renews && !letter ? iso(term.end - noticeDays * DAY) : null,
  };
}

function contractText(c, { r, date, number, span, fee }) {
  const notice = number(c.notice);
  const renewal = c.renewal
    ? r.pick([
      `After that it is extended by further periods of ${span(c.renewal)} each, unless either side gives notice in writing at least ${notice} days before the end of the running term.`,
      `At the end of each term it continues for another ${span(c.renewal)}. Either side can prevent this by written notice, which must reach the other at least ${notice} days before the last day of the term.`,
    ])
    : r.pick([
      `It then ends without further notice. To end it at the close of the term for other reasons, or to open talks about a new agreement, the parties use a notice period of ${notice} days.`,
      `There is no automatic extension. Where this agreement refers to a notice period, it is ${notice} days.`,
    ]);
  const other = r.shuffle([
    `**Payment.** Invoices are due within ${r.pick([14, 30, 45])} days. Late payments bear interest of ${r.pick([4, 5, 8])}% a year. After ${r.pick([30, 60])} days the supplier may suspend the service.`,
    `**Liability.** Each side's liability in a contract year is limited to ${c.currency} ${comma(r.int(20, 90) * 1000)}, except where the law doesn't allow a limit.`,
    `**Serious breach.** If one side breaks an important duty and doesn't put it right within ${r.pick([10, 14, 21])} days of a written warning, the other may end the agreement at once.`,
    `**Confidentiality.** Both sides keep what they learn about each other secret during the agreement and for ${r.pick(["two", "three", "five"])} years after it.`,
    `**Service level.** The supplier answers urgent requests within ${r.pick([2, 4, 8])} hours and others within ${r.pick([1, 2, 3])} working days. A credit of ${r.pick([2, 5])}% of the fee applies to every month in which it fails to.`,
    `**Set-up.** A single set-up charge of ${c.currency} ${comma(r.int(3, 20) * 100)} was paid on signing and is not part of the regular fee.`,
  ]);
  const core = [
    `**Start and term.** This agreement starts on ${date(c.start)} and has a first term of ${span(c.term)}. ${renewal}`,
    `**Price.** For the services the customer pays ${fee(c.fee, c.currency)}. The price does not include tax.`,
  ];
  const clauses = [...other.slice(0, 2), core[0], ...other.slice(2, 4), core[1], ...other.slice(4)].map((t, i) => `${i + 1}. ${t}`);
  return `# Service agreement ${c.id}\n\nbetween **${c.vendor}** ("the supplier") and **Marlow & Finch Ltd** ("the customer").\n\nDrawn up on ${date(c.start - r.int(5, 40) * DAY)}.\n\n${clauses.join("\n\n")}\n\nSigned for the supplier and for the customer.\n`;
}

function amendmentText(c, { field, from, signed, value }, { r, date, number, fee }) {
  const body = {
    fee: () => `The price clause is replaced. From the effective date the customer pays ${fee(value, c.currency)}.`,
    notice: () => `Wherever the agreement names a notice period, it is now ${number(value)} days.`,
    vendor: () => `The supplier has transferred the agreement with all rights and duties to **${value}**, which takes its place from the effective date.`,
    stop: () => "The agreement is no longer extended automatically. It ends with the term that is running on the effective date.",
  }[field]();
  const signature = signed
    ? r.pick(["Signed by both parties.", `Signed for the supplier on ${date(from - 9 * DAY)}. Signed for Marlow & Finch on ${date(from - 6 * DAY)}.`])
    : r.pick([`Signed for the supplier on ${date(from - 9 * DAY)}. Signed for Marlow & Finch: ____________`, "Draft 2 for discussion. Signature fields left open until both sides agree."]);
  return `# Amendment to agreement ${c.id}\n\nEffective date: ${date(from)}\n\n${body}\n\nEverything else in the agreement stays as it is.\n\n${signature}\n`;
}

function letterText(c, received, ours, { r, date }) {
  const sent = received - r.int(2, 6) * DAY;
  return ours
    ? `Marlow & Finch Ltd to ${c.vendor}\n\nDate of letter: ${date(sent)}\n\nRe: agreement ${c.id}\n\nWe do not want to continue this agreement and give notice to end it at the earliest date the contract allows. Please confirm the last day of service.\n\n---\nDelivery receipt: handed over to the supplier on ${date(received)}.\n`
    : `${c.vendor} to Marlow & Finch Ltd\n\nDate of letter: ${date(sent)}\n\nRe: agreement ${c.id}\n\nAs we are changing our range of services, we hereby give notice to end the above agreement at the earliest possible date. Thank you for your trust.\n\n---\nStamp of our post room: received ${date(received)}.\n`;
}

const withdrawalText = (c, day, received, ours, { date }) => `${ours ? "Marlow & Finch Ltd" : c.vendor} to ${ours ? c.vendor : "Marlow & Finch Ltd"}\n\nDate of letter: ${date(day)}\n\nRe: agreement ${c.id}\n\nWe withdraw the notice that was delivered on ${date(received)}. As agreed by phone, the contract goes on as if it had never been sent. Please countersign.\n\n---\nCountersigned and returned.\n`;
