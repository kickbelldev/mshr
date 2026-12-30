import { describe, expect, it } from "vitest";
import { diffOf, wordsOf, type Piece } from "./diff.js";

const patch = (...lines: string[]) => ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,9 +1,9 @@", ...lines, ""].join("\n");
const same = (n: number) => Array.from({ length: n }, (_, i) => ` line ${i}`);
const text = (line: Piece[]) => line.map((piece) => piece.text).join("");

describe("diffOf", () => {
  it("pairs what changed on both sides and folds what did not", () => {
    const { old, now, parts, cut } = diffOf(patch(...same(20), "-one", "-two", "+uno", ...same(3), "+new", ...same(12), "-gone", "\\ No newline at end of file"), "a.txt");
    expect(parts).toEqual([
      { kind: "fold", old: [0, 16], now: [0, 16] },
      { kind: "same", old: [16, 4], now: [16, 4] },
      { kind: "changed", old: [20, 2], now: [20, 1] },
      { kind: "same", old: [22, 3], now: [21, 3] },
      { kind: "added", old: [25, 0], now: [24, 1] },
      { kind: "same", old: [25, 4], now: [25, 4] },
      { kind: "fold", old: [29, 4], now: [29, 4] },
      { kind: "same", old: [33, 4], now: [33, 4] },
      { kind: "removed", old: [37, 1], now: [37, 0] },
    ]);
    expect([old.length, now.length, text(old[21]!), text(now[24]!), cut]).toEqual([38, 37, "two", "new", false]);
  });

  it("colours code across lines, also around a changed word", () => {
    const { old, now } = diffOf(patch(" /* a", "- b */ const n = 1;", "+ b */ const n = 20;"), "src/a.ts");
    expect(old[0]).toEqual([{ text: "/* a", look: "comment" }]);
    expect(now[1]).toEqual([
      { text: " b */", look: "comment" }, { text: " " }, { text: "const", look: "keyword" }, { text: " n = " }, { text: "20", look: "number", mark: true }, { text: ";" },
    ]);
  });

  it("cuts very long files and lines, and lines up tabs", () => {
    const { now, cut } = diffOf(patch(`+${"x".repeat(5000)}`, "+a\tb\r", ...Array<string>(12_000).fill("+y")), "a.unknown");
    expect([now.length, cut, text(now[0]!).length, text(now[1]!)]).toEqual([10_000, true, 1001, "a   b"]);
    const added = diffOf(patch("+const a = 1;"), "a.ts");
    expect([added.old, added.now.length, added.parts]).toEqual([[], 1, [{ kind: "added", old: [0, 0], now: [0, 1] }]]);
    expect(diffOf("", "a.png")).toEqual({ old: [], now: [], parts: [], cut: false });
  });
});

describe("wordsOf", () => {
  const marks = (old: string[], now: string[]) => {
    const [a, b] = wordsOf(old, now);
    return [old.flatMap((line, i) => a[i]!.map(([s, e]) => line.slice(s, e))), now.flatMap((line, i) => b[i]!.map(([s, e]) => line.slice(s, e)))];
  };
  it("marks only the words that differ, also when a line was split", () => {
    expect(marks(["find(items, text)"], ["find(items, text, from)"])).toEqual([[], [", from"]]);
    expect(marks(["call(a, b);"], ["call(", "  a,", "  c", ");"])).toEqual([["b"], ["c"]]);
  });
  it("marks nothing when almost everything differs", () => {
    expect(marks(["return items;"], ["const words = text.split();"])).toEqual([[], []]);
  });
});
