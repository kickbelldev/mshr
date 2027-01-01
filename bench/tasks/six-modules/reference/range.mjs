const PRE = "(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?";
const FULL = new RegExp(`^(\\d+)\\.(\\d+)\\.(\\d+)${PRE}$`);

function version(text) {
  const m = typeof text === "string" ? FULL.exec(text) : null;
  if (!m) throw new TypeError(`not a version: ${text}`);
  return { n: [+m[1], +m[2], +m[3]], pre: m[4] === undefined ? [] : m[4].split(".") };
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.n[i] !== b.n[i]) return a.n[i] - b.n[i];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i], b.pre[i]];
    if (x === y) continue;
    const [p, q] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (p && q) { if (+x !== +y) return +x - +y; } else if (p !== q) return p ? -1 : 1;
    else return x < y ? -1 : 1;
  }
  return a.pre.length - b.pre.length;
}

/** 1, 1.2, 1.2.x, * … 또는 온전한 버전. given: 적힌 숫자. */
function partial(text) {
  if (FULL.test(text)) return { ...version(text), given: 3 };
  const parts = text.split(".");
  if (!text || parts.length > 3) throw new TypeError(`not a range: ${text}`);
  const open = parts.findIndex((p) => /^[x*]$/.test(p));
  const given = open < 0 ? parts : parts.slice(0, open);
  if (!given.every((p) => /^\d+$/.test(p)) || (open >= 0 && !parts.slice(open).every((p) => /^[x*]$/.test(p)))) throw new TypeError(`not a range: ${text}`);
  return { n: [0, 1, 2].map((i) => +(given[i] ?? 0)), pre: [], given: given.length };
}

/** at번째 숫자를 하나 올린 판의 바로 아래 (그 판의 prerelease도 뺀다). */
const below = (n, at) => ({ op: "<", v: { n: n.map((x, i) => (i < at ? x : i === at ? x + 1 : 0)), pre: ["0"] }, limit: true });
const from = (p) => ({ op: ">=", v: { n: p.n, pre: p.pre } });
const within = (p) => (p.given === 0 ? [] : p.given === 3 ? [{ op: "=", v: p }] : [from(p), below(p.n, p.given - 1)]);

function conditions(set) {
  const hyphen = /^(\S+) +- +(\S+)$/.exec(set);
  if (hyphen) {
    const [a, b] = [partial(hyphen[1]), partial(hyphen[2])];
    return [from(a), ...(b.given === 3 ? [{ op: "<=", v: b }] : b.given ? [below(b.n, b.given - 1)] : [])];
  }
  return set.split(/ +/).filter(Boolean).flatMap((text) => {
    const m = /^(>=|<=|>|<|=|~|\^)?(.*)$/s.exec(text);
    if (m[1] === "~") {
      const p = partial(m[2]);
      return p.given === 3 ? [from(p), below(p.n, 1)] : within(p);
    }
    if (m[1] === "^") {
      const p = partial(m[2]);
      if (!p.given) return [];
      const lead = p.n.findIndex((x) => x > 0);
      return [from(p), below(p.n, lead < 0 ? p.given - 1 : lead)];
    }
    if (m[1]) return [{ op: m[1], v: version(m[2]) }];
    return within(partial(m[2]));
  });
}

const HOLDS = { ">": (c) => c > 0, ">=": (c) => c >= 0, "<": (c) => c < 0, "<=": (c) => c <= 0, "=": (c) => c === 0 };

export function satisfies(text, range) {
  const v = version(text);
  if (typeof range !== "string") throw new TypeError("not a range");
  const sets = range.split("||").map((s) => conditions(s.trim()));
  return sets.some((all) => all.every(({ op, v: w }) => HOLDS[op](compare(v, w)))
    && (!v.pre.length || all.some(({ v: w, limit }) => !limit && w.pre.length && w.n.every((x, i) => x === v.n[i]))));
}

export function highest(versions, range) {
  return versions.filter((v) => satisfies(v, range)).sort((a, b) => compare(version(b), version(a)))[0] ?? null;
}
