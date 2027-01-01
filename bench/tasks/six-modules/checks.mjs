/** 숨겨 둔 검사. 명세(specs/)에 적힌 것만 본다. 이름은 결과 표에 그대로 나온다. */
import assert from "node:assert/strict";

const eq = assert.deepEqual;
const typeError = (fn) => assert.throws(fn, TypeError);
const rangeError = (fn) => assert.throws(fn, RangeError);
const syntax = (fn, line) => assert.throws(fn, (e) => e instanceof SyntaxError && e.line === line);
const utc = (text) => new Date(`${text}Z`);

export const duration = {
  "adds up parts": ({ parse }) => eq(["1h30m", "2d 4h", "1w", "250ms", " 1 h  5 s "].map(parse), [5400000, 187200000, 604800000, 250, 3605000]),
  "reads decimals and rounds": ({ parse }) => eq([parse("1.5h"), parse("0.0015s"), parse("-0.0015s"), parse("1.0004s")], [5400000, 2, -2, 1000]),
  "negates the whole duration": ({ parse }) => eq(parse("-1h30m"), -5400000),
  "reads a bare zero and never returns -0": ({ parse }) => { assert.ok(Object.is(parse("0"), 0)); assert.ok(Object.is(parse("-0h"), 0)); },
  "refuses wrong order and repeats": ({ parse }) => ["30m1h", "1h2h", "1ms 1s"].forEach((t) => typeError(() => parse(t))),
  "refuses what is not a duration": ({ parse }) => ["", "  ", "5", "h", "1H", "1h-30m", "--1h", "1.h", ".5h", "1e3s", "1h x", 5, null].forEach((t) => typeError(() => parse(t))),
  "formats two parts by default": ({ format }) => eq([format(5400000), format(90061000), format(1500), format(14 * 86400000)], ["1h 30m", "1d 1h", "1s 500ms", "14d"]),
  "rounds to the last shown unit and carries": ({ format }) => eq([format(3599999), format(5430000), format(5429999), format(86399999, { parts: 1 })], ["1h", "1h 31m", "1h 30m", "1d"]),
  "takes other numbers of parts": ({ format }) => eq([format(90061001, { parts: 5 }), format(90061001, { parts: 1 }), format(61000, { parts: 9 })], ["1d 1h 1m 1s 1ms", "1d", "1m 1s"]),
  "leaves out zeros, keeps the sign": ({ format }) => eq([format(0), format(3605000, { parts: 3 }), format(-5400000)], ["0ms", "1h 5s", "-1h 30m"]),
  "refuses what is not a finite number": ({ format }) => [NaN, Infinity, "5", undefined].forEach((v) => typeError(() => format(v))),
};

export const csv = {
  "reads rows with any line ending": ({ parse }) => eq(parse("a,b\r\nc,d\ne,f\rg,h\n"), [["a", "b"], ["c", "d"], ["e", "f"], ["g", "h"]]),
  "reads quoted fields": ({ parse }) => eq(parse('"a,b","c""d","e\r\nf"\n,'), [["a,b", 'c"d', "e\r\nf"], ["", ""]]),
  "keeps quotes and spaces inside plain fields": ({ parse }) => eq(parse('a, "b",5" pipe , c '), [["a", ' "b"', '5" pipe ', " c "]]),
  "skips empty lines but not empty fields": ({ parse }) => eq(parse('\n\na\n\n""\n\n'), [["a"], [""]]),
  "drops the byte order mark": ({ parse }) => eq(parse('\uFEFF"a",b'), [["a", "b"]]),
  "reports text after a closing quote": ({ parse }) => { syntax(() => parse('a\n"b"c'), 2); syntax(() => parse('"a\nb" ,c'), 2); },
  "reports where an open quote starts": ({ parse }) => syntax(() => parse('a\r\nb,"c\nd\n'), 2),
  "makes objects from a header": ({ parse }) => eq(parse("a,b\n1,2\n3\n", { header: true }), [{ a: "1", b: "2" }, { a: "3", b: "" }]),
  "numbers repeated names": ({ parse }) => eq(parse("a,a,b,a\n1,2,3,4", { header: true }), [{ a: "1", a_2: "2", b: "3", a_3: "4" }]),
  "reports a row that is too long": ({ parse }) => syntax(() => parse('a,b\n"x\ny",2\n"1\n1",2,3\n', { header: true }), 4),
  "takes another delimiter": ({ parse, stringify }) => { eq(parse("a;b,c\n", { delimiter: ";" }), [["a", "b,c"]]); eq(stringify([["a;b", "c,d"]], { delimiter: ";" }), '"a;b";c,d'); },
  "quotes only when needed": ({ stringify }) => eq(stringify([["a", "b,c", 'd"e', " f", "g h", "i\n"], [null, undefined, 0, false]]), 'a,"b,c","d""e"," f",g h,"i\n"\r\n,,0,false'),
  "round trips a single empty field": ({ parse, stringify }) => { eq(stringify([[""], ["a"], [null]]), '""\r\na\r\n""'); eq(parse(stringify([[""], ["a"]])), [[""], ["a"]]); },
};

const all = (fn, range, yes, no) => {
  for (const v of yes) assert.equal(fn(v, range), true, `${v} in ${range}`);
  for (const v of no) assert.equal(fn(v, range), false, `${v} not in ${range}`);
};
export const range = {
  "compares exact versions and limits": ({ satisfies }) => { all(satisfies, "1.2.3", ["1.2.3"], ["1.2.4", "1.2.3-a"]); all(satisfies, "=1.2.3", ["1.2.3"], ["1.2.2"]); all(satisfies, ">1.2.3 <=1.10.0", ["1.2.4", "1.10.0"], ["1.2.3", "1.10.1"]); },
  "reads partial versions": ({ satisfies }) => { all(satisfies, "1.2.x", ["1.2.0", "1.2.9"], ["1.3.0", "1.1.9"]); all(satisfies, "1", ["1.0.0", "1.9.9"], ["2.0.0", "0.9.9"]); all(satisfies, "1.*", ["1.5.0"], ["2.0.0"]); all(satisfies, "*", ["0.0.1", "9.9.9"], ["1.0.0-a"]); all(satisfies, "", ["3.0.0"], []); },
  "reads tilde": ({ satisfies }) => { all(satisfies, "~1.2.3", ["1.2.3", "1.2.99"], ["1.2.2", "1.3.0"]); all(satisfies, "~1.2", ["1.2.0"], ["1.3.0"]); all(satisfies, "~1", ["1.9.0"], ["2.0.0"]); },
  "reads caret": ({ satisfies }) => { all(satisfies, "^1.2.3", ["1.2.3", "1.99.0"], ["1.2.2", "2.0.0"]); all(satisfies, "^0.2.3", ["0.2.9"], ["0.3.0", "0.2.2"]); all(satisfies, "^0.0.3", ["0.0.3"], ["0.0.4"]); },
  "reads caret with zeros and missing parts": ({ satisfies }) => { all(satisfies, "^0", ["0.0.0", "0.9.9"], ["1.0.0"]); all(satisfies, "^0.0", ["0.0.9"], ["0.1.0"]); all(satisfies, "^0.0.0", ["0.0.0"], ["0.0.1"]); all(satisfies, "^1.2", ["1.2.0", "1.9.0"], ["1.1.9", "2.0.0"]); },
  "reads hyphens": ({ satisfies }) => { all(satisfies, "1.2.3 - 2.3.4", ["1.2.3", "2.3.4"], ["2.3.5", "1.2.2"]); all(satisfies, "1.2.3 - 2.3", ["2.3.99"], ["2.4.0"]); all(satisfies, "1.2 - 2", ["1.2.0", "2.99.0"], ["1.1.9", "3.0.0"]); },
  "reads alternatives": ({ satisfies }) => all(satisfies, "^1.2.0 || >=3.0.0 <3.1.0", ["1.5.0", "3.0.9"], ["2.0.0", "3.1.0"]),
  "keeps prereleases out unless named": ({ satisfies }) => { all(satisfies, ">=1.2.3-beta.2", ["1.2.3-beta.2", "1.2.3-beta.10", "1.2.3", "2.0.0"], ["1.2.3-beta.1", "1.2.4-beta.1"]); all(satisfies, "^1.2.3-rc.1", ["1.2.3-rc.2"], ["2.0.0-rc.1", "1.3.0-rc.1"]); all(satisfies, "1.x", [], ["1.2.3-beta", "2.0.0-0"]); },
  "orders prereleases": ({ highest }) => { const r = ">=1.0.0-0"; const list = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"]; for (let i = 1; i < list.length; i++) { eq(highest([list[i - 1], list[i]], r), list[i]); eq(highest([list[i], list[i - 1]], r), list[i]); } },
  "finds the highest": ({ highest }) => { eq(highest(["1.2.3", "1.10.0", "1.9.9", "2.0.0"], "^1.0.0"), "1.10.0"); eq(highest(["1.2.3"], "^2.0.0"), null); eq(highest([], "*"), null); },
  "refuses what is not a version": ({ satisfies, highest }) => { ["1.2", "v1.2.3", "1.2.3+5", "", "a.b.c", null].forEach((v) => typeError(() => satisfies(v, "*"))); typeError(() => highest(["1.0.0", "1"], "*")); },
  "refuses what is not a range": ({ satisfies }) => [">1.2", "foo", "^", ">= 1.2.3", "1.x.3", "1.2.3.4", "1.2.3 -"].forEach((r) => typeError(() => satisfies("1.2.3", r))),
};

export const template = {
  "inserts and escapes values": ({ render }) => eq(render(`{{a}} {{ b }} {{{a}}}`, { a: `<&>"'`, b: 5 }), `&lt;&amp;&gt;&quot;&#39; 5 <&>"'`),
  "follows paths and ignores what is missing": ({ render }) => eq(render("{{u.name}}|{{l.1}}|{{x.y.z}}|{{n}}|{{u.constructor}}|{{z}}", { u: { name: "A" }, l: [1, 2], n: null, z: false }), "A|2||||false"),
  "chooses with if": ({ render }) => eq(["x", "", 0, [], [0], null, "0"].map((v) => render("{{#if v}}y{{else}}n{{/if}}", { v })), ["y", "n", "n", "n", "y", "n", "y"]),
  "repeats with each": ({ render }) => eq(render("{{#each l}}{{@index}}{{#if @first}}^{{/if}}{{n}}{{#if @last}}${{else}},{{/if}}{{/each}}", { l: [{ n: "a" }, { n: "b" }, { n: "c" }] }), "0^a,1b,2c$"),
  "uses else of each": ({ render }) => eq([[], null, "text", { a: 1 }].map((l) => render("{{#each l}}x{{else}}none{{/each}}", { l })), ["none", "none", "none", "none"]),
  "looks outwards for names": ({ render }) => eq(render("{{#each l}}{{n}}{{t}}{{this.t}};{{/each}}", { t: "T", l: [{ n: 1 }, { n: 2, t: "own" }] }), "1T;2ownown;"),
  "looks up only the first part outwards": ({ render }) => eq(render("{{#each l}}[{{u.a}}]{{/each}}", { u: { a: "out" }, l: [{ u: {} }, {}] }), "[][out]"),
  "goes out with ../": ({ render }) => eq(render("{{#each a}}{{#each b}}{{n}}{{../n}}{{../../n}} {{/each}}{{/each}}", { n: "r", a: [{ n: "a", b: [{ n: "b" }, { n: "c" }] }] }), "bar car "),
  "has this inside and outside": ({ render }) => { eq(render("{{#each l}}<{{this}}>{{/each}}", { l: ["a", 2] }), "<a><2>"); eq(render("{{this}}", "x"), "x"); },
  "drops lines that hold only a block tag": ({ render }) => eq(render("a\n  {{#if x}}\t\nb\n{{else}}\nc\n{{/if}}\nd {{#if x}}e{{/if}}\n{{/* */}}".replace("{{/* */}}", ""), { x: 1 }), "a\nb\nd e\n"),
  "keeps the lines of values": ({ render }) => eq(render("a\n{{none}}\n{{#each l}}\n- {{this}}\n{{/each}}\n{{none}}", { l: [1, 2] }), "a\n\n- 1\n- 2\n"),
  "pairs else with the innermost block": ({ render }) => eq(render("{{#if a}}{{#if b}}1{{else}}2{{/if}}{{else}}3{{/if}}", { a: 1, b: 0 }), "2"),
  "reports wrong tags with their line": ({ render }) => { syntax(() => render("a\n{{#if x}}\n{{/each}}", {}), 3); syntax(() => render("\n{{else}}", {}), 2); syntax(() => render("{{#if a}}\n{{else}}\n{{else}}\n{{/if}}", {}), 3); syntax(() => render("x\n{{/if}}", {}), 2); syntax(() => render("x\n{{#unless a}}{{/unless}}", {}), 2); syntax(() => render("x\n\n{{}}", {}), 3); },
  "reports the block that never closes": ({ render }) => syntax(() => render("a\n{{#if x}}\n{{#each y}}\n{{/each}}\n", {}), 2),
};

const at = (fn, expr, from) => fn(expr, utc(from))?.toISOString().slice(0, 16) ?? null;
export const cron = {
  "finds the next time, never the same": ({ next }) => eq([at(next, "* * * * *", "2027-01-01T00:00:00"), at(next, "0 0 * * *", "2027-01-01T00:00:00"), at(next, "30 9 * * *", "2027-01-01T09:29:59")], ["2027-01-01T00:01", "2027-01-02T00:00", "2027-01-01T09:30"]),
  "clears seconds": ({ next }) => eq(next("* * * * *", new Date(Date.UTC(2027, 0, 1, 0, 0, 30, 5))).getTime(), Date.UTC(2027, 0, 1, 0, 1)),
  "reads lists, ranges and steps": ({ next }) => eq([at(next, "*/15 * * * *", "2027-01-01T00:16:00"), at(next, "10-40/10 * * * *", "2027-01-01T00:41:00"), at(next, "5/15 * * * *", "2027-01-01T00:36:00"), at(next, "1,3,59 2-4 * * *", "2027-01-01T04:59:00")], ["2027-01-01T00:30", "2027-01-01T01:10", "2027-01-01T00:50", "2027-01-02T02:01"]),
  "reads names": ({ next }) => eq([at(next, "0 0 1 feb *", "2027-03-01T00:00:00"), at(next, "0 0 * * Mon-fri", "2027-01-01T00:00:00"), at(next, "0 0 * JAN,mar sun", "2027-01-31T00:00:00")], ["2028-02-01T00:00", "2027-01-04T00:00", "2027-03-07T00:00"]),
  "knows both Sundays": ({ next }) => eq([at(next, "0 0 * * 7", "2027-01-01T00:00:00"), at(next, "0 0 * * 0", "2027-01-01T00:00:00"), at(next, "0 0 * * 6-7", "2027-01-02T00:00:00"), at(next, "0 0 * * 5/2", "2027-01-01T00:00:00")], ["2027-01-03T00:00", "2027-01-03T00:00", "2027-01-03T00:00", "2027-01-08T00:00"]),
  "takes either day field when both are set": ({ next }) => eq([at(next, "0 0 13 * 5", "2027-01-08T00:00:00"), at(next, "0 0 13 * 5", "2027-01-13T00:00:00")], ["2027-01-13T00:00", "2027-01-15T00:00"]),
  "takes both day fields when one starts with *": ({ next }) => eq([at(next, "0 0 * * 1", "2027-01-01T00:00:00"), at(next, "0 0 */2 * 1", "2027-01-01T00:00:00"), at(next, "0 0 13 * *", "2027-01-01T00:00:00")], ["2027-01-04T00:00", "2027-01-11T00:00", "2027-01-13T00:00"]),
  "skips months that are too short": ({ next }) => eq([at(next, "0 12 31 * *", "2027-01-31T12:00:00"), at(next, "59 23 31 12 *", "2027-12-31T23:59:00")], ["2027-03-31T12:00", "2028-12-31T23:59"]),
  "finds leap days": ({ next }) => eq([at(next, "0 0 29 2 *", "2027-01-01T00:00:00"), at(next, "0 0 29 2 *", "2096-03-01T00:00:00")], ["2028-02-29T00:00", "2104-02-29T00:00"]),
  "returns null for dates that never come": ({ next }) => { const t = Date.now(); eq(next("0 0 30 2 *", utc("2027-01-01T00:00:00")), null); eq(next("0 0 31 4,6 *", utc("2027-01-01T00:00:00")), null); assert.ok(Date.now() - t < 1000); },
  "refuses what it can't read": ({ next }) => ["* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "*/0 * * * *", "5-1 * * * *", "* * * * SAT-SUN", "a * * * *", "1,,2 * * * *", "-1 * * * *", "1.5 * * * *", "* * * FOO *", ""].forEach((e) => rangeError(() => next(e, utc("2027-01-01T00:00:00")))),
};

const text = "a\nb\nc\nd\ne\nf\ng\nh\n";
const noFit = (fn, hunk) => assert.throws(fn, (e) => e instanceof Error && !(e instanceof SyntaxError) && e.hunk === hunk);
const badPatch = (fn) => assert.throws(fn, SyntaxError);
export const patch = {
  "replaces, adds and removes lines": ({ apply }) => eq(apply(text, "--- a\n+++ b\n@@ -2,3 +2,3 @@ note\n b\n-c\n+C\n d\n@@ -7,2 +7,2 @@\n-g\n h\n+i\n"), "a\nb\nC\nd\ne\nf\nh\ni\n"),
  "reads counts that are left out": ({ apply }) => eq(apply(text, "@@ -3 +3 @@\n-c\n+X"), "a\nb\nX\nd\ne\nf\ng\nh\n"),
  "inserts without old lines": ({ apply }) => eq([apply(text, "@@ -0,0 +1 @@\n+0\n"), apply(text, "@@ -8,0 +9 @@\n+i\n"), apply("", "@@ -0,0 +1,2 @@\n+a\n+b\n")], [`0\n${text}`, `${text}i\n`, "a\nb\n"]),
  "looks around, earlier first": ({ apply }) => { eq(apply("x\nq\nx\nq\nx\n", "@@ -2,1 +2,1 @@\n-x\n+y\n"), "y\nq\nx\nq\nx\n"); eq(apply(`0\n0\n${text}`, "@@ -2,1 +2,1 @@\n-b\n+B\n"), `0\n0\n${text.replace("b", "B")}`); },
  "carries the distance to the next hunk": ({ apply }) => eq(apply("n\nn\na\nz\nk\nz\nz\nz\n", "@@ -1,1 +1,1 @@\n-a\n+A\n@@ -4,1 +4,1 @@\n-z\n+Z\n"), "n\nn\nA\nz\nk\nZ\nz\nz\n"),
  "counts old lines only": ({ apply }) => eq(apply("a\nb\nc\nb\nc\nb\n", "@@ -1,1 +1,3 @@\n a\n+1\n+2\n@@ -4,1 +6,1 @@\n-b\n+B\n"), "a\n1\n2\nb\nc\nB\nc\nb\n"),
  "never goes back before the last hunk": ({ apply }) => noFit(() => apply("a\nb\nc\n", "@@ -2,1 +2,1 @@\n-b\n+B\n@@ -3,1 +3,1 @@\n-a\n+A\n"), 2),
  "reports the hunk that doesn't fit": ({ apply }) => { noFit(() => apply(text, "@@ -1,1 +1,1 @@\n-z\n+y\n"), 1); noFit(() => apply("a\n", "@@ -5,0 +6 @@\n+x\n"), 1); },
  "handles a missing last line ending": ({ apply }) => { eq(apply("a\nb", "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n"), "a\nc\n"); eq(apply("a\nb\n", "@@ -2 +2 @@\n-b\n+b\n\\ No newline at end of file\n"), "a\nb"); noFit(() => apply("a\nb", "@@ -2 +2 @@\n-b\n+c\n"), 1); noFit(() => apply("b\n", "@@ -1 +1 @@\n-b\n\\ No newline at end of file\n+c\n"), 1); },
  "takes an empty line as a kept one": ({ apply }) => eq(apply("a\n\nb\n", "@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n"), "a\n\nc\n"),
  "refuses counts that don't add up": ({ apply }) => { badPatch(() => apply(text, "@@ -1,3 +1,3 @@\n a\n-b\n+B\n")); badPatch(() => apply(text, "@@ -1,1 +1,1 @@\n-a\n+A\n b\n")); badPatch(() => apply(text, "@@ -1,2 +1,2 @@\n a\n+x\n+y\n")); },
  "leaves the text alone without hunks": ({ apply }) => eq([apply(text, ""), apply(text, "diff --git a b\nindex 1..2\n")], [text, text]),
  "can remove everything": ({ apply }) => eq(apply("a\nb\n", "@@ -1,2 +0,0 @@\n-a\n-b\n"), ""),
};
