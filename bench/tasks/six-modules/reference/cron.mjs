const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const FIELDS = [{ min: 0, max: 59 }, { min: 0, max: 23 }, { min: 1, max: 31 }, { min: 1, max: 12, names: MONTHS, base: 1 }, { min: 0, max: 7, top: 6, names: DAYS, base: 0 }];

function read(text, { min, max, top = max, names = [], base = 0 }) {
  const bad = () => new RangeError(`can't read the cron field: ${text}`);
  const value = (t) => {
    const named = names.indexOf(t.toUpperCase());
    if (named >= 0) return named + base;
    if (!/^\d+$/.test(t) || +t < min || +t > max) throw bad();
    return +t;
  };
  const out = new Set();
  for (const item of text.split(",")) {
    const m = /^(?:(\*)|(\w+)(?:-(\w+))?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw bad();
    const step = m[4] === undefined ? 1 : +m[4];
    if (!step) throw bad();
    const a = m[1] ? min : value(m[2]);
    const b = m[1] ? top : m[3] !== undefined ? value(m[3]) : m[4] !== undefined ? top : a;
    if (a > b && m[3] !== undefined) throw bad();
    for (let x = a; x <= b; x += step) out.add(x);
  }
  return out;
}

export function next(expression, from) {
  const fields = expression.trim().split(/[ \t]+/);
  if (fields.length !== 5) throw new RangeError("a cron expression has five fields");
  const [minutes, hours, days, months, weekdays] = fields.map((f, i) => read(f, FIELDS[i]));
  if (weekdays.has(7)) weekdays.add(0);
  const either = !fields[2].startsWith("*") && !fields[4].startsWith("*");
  const t = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  const last = t.getUTCFullYear() + 9;
  while (t.getUTCFullYear() <= last) {
    if (!months.has(t.getUTCMonth() + 1)) {
      t.setUTCMonth(t.getUTCMonth() + 1, 1);
      t.setUTCHours(0, 0);
      continue;
    }
    const [d, w] = [days.has(t.getUTCDate()), weekdays.has(t.getUTCDay())];
    if (!(either ? d || w : d && w)) {
      t.setUTCDate(t.getUTCDate() + 1);
      t.setUTCHours(0, 0);
      continue;
    }
    if (!hours.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0);
      continue;
    }
    if (minutes.has(t.getUTCMinutes())) return t;
    t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  return null;
}
