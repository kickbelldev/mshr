function linesOf(text) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lines;
}

function hunksOf(patch) {
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const hunks = [];
  let i = 0;
  while (i < lines.length && !lines[i].startsWith("@@")) i++;
  while (i < lines.length) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
    if (!head) {
      if (lines[i].startsWith("@@")) throw new SyntaxError("can't read the hunk header");
      i++;
      continue;
    }
    i++;
    let [a, b] = [+(head[2] ?? 1), +(head[4] ?? 1)];
    const hunk = { start: +head[1], old: [], now: [], count: a };
    while (a > 0 || b > 0) {
      const line = lines[i++];
      if (line === undefined) throw new SyntaxError("the hunk is shorter than its counts");
      const mark = line === "" ? " " : line[0];
      if (!" -+".includes(mark)) throw new SyntaxError("unexpected line in a hunk");
      let text = `${line.slice(1)}\n`;
      if (lines[i]?.startsWith("\\")) {
        text = text.slice(0, -1);
        i++;
      }
      if (mark !== "+") { hunk.old.push(text); a--; }
      if (mark !== "-") { hunk.now.push(text); b--; }
      if (a < 0 || b < 0) throw new SyntaxError("the hunk doesn't match its counts");
    }
    if (i < lines.length && /^[ +-]/.test(lines[i])) throw new SyntaxError("the hunk is longer than its counts");
    hunks.push(hunk);
  }
  return hunks;
}

export function apply(text, patch) {
  const lines = linesOf(text);
  const out = [];
  let done = 0;
  let drift = 0;
  hunksOf(patch).forEach((hunk, k) => {
    const fail = () => Object.assign(new Error(`hunk ${k + 1} doesn't fit`), { hunk: k + 1 });
    const wanted = hunk.start + drift - (hunk.count ? 1 : 0);
    let at = -1;
    if (!hunk.count) at = wanted;
    else {
      const fits = (p) => p >= done && p + hunk.old.length <= lines.length && hunk.old.every((l, j) => lines[p + j] === l);
      for (let d = 0; d <= lines.length + Math.abs(wanted) && at < 0; d++) {
        if (fits(wanted - d)) at = wanted - d;
        else if (fits(wanted + d)) at = wanted + d;
      }
    }
    if (at < done || at > lines.length) throw fail();
    drift += at - wanted;
    out.push(...lines.slice(done, at), ...hunk.now);
    done = at + hunk.old.length;
  });
  return [...out, ...lines.slice(done)].join("");
}
