const MS = { w: 604800000, d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 };
const ORDER = Object.keys(MS);

export function parse(text) {
  const bad = () => new TypeError(`not a duration: ${text}`);
  if (typeof text !== "string") throw bad();
  let rest = text.trim();
  const negative = rest.startsWith("-");
  if (negative) rest = rest.slice(1);
  if (rest === "0") return 0;
  if (!/^\d/.test(rest)) throw bad();
  let sum = 0;
  let last = -1;
  while (rest) {
    const m = /^(\d+(?:\.\d+)?) *(ms|[wdhms]) */.exec(rest);
    if (!m) throw bad();
    const at = ORDER.indexOf(m[2]);
    if (at <= last) throw bad();
    last = at;
    sum += Number(m[1]) * MS[m[2]];
    rest = rest.slice(m[0].length);
  }
  const whole = Math.round(sum);
  return negative && whole ? -whole : whole;
}

export function format(ms, { parts = 2 } = {}) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) throw new TypeError(`not a number of milliseconds: ${ms}`);
  const units = ["d", "h", "m", "s", "ms"];
  let value = Math.abs(ms);
  for (;;) {
    const first = units.findIndex((u) => value >= MS[u]);
    const shown = first < 0 ? ["ms"] : units.slice(first, first + parts);
    const step = MS[shown.at(-1)];
    const rounded = Math.floor(value / step + 0.5) * step;
    if (rounded !== value) {
      value = rounded;
      continue;
    }
    if (!value) return "0ms";
    const out = [];
    for (const u of shown) {
      const n = Math.floor(value / MS[u]);
      value -= n * MS[u];
      if (n) out.push(`${n}${u}`);
    }
    return (ms < 0 ? "-" : "") + out.join(" ");
  }
}
