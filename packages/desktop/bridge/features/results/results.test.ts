import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workDir } from "@mshr/project";
import { changesOf, sheetOf, type Changes, type Shown } from "./changes.js";
import { treesOf } from "../../entities/work/folders.js";
import { kindOf } from "../../lib/kinds.js";
import { sizeOf } from "../../lib/pictures.js";
import { pageOf, sortOut } from "./results.js";
import { rowsOf } from "../../lib/tables.js";

const ID = "20261230120000-abcd";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AARBAAAwAf+gH/6fsqaQAAAABJRU5ErkJggg==", "base64");
let base: string;
let top: string;
let had: string | undefined;
const write = (path: string, data: string | Buffer) => {
  mkdirSync(dirname(join(top, path)), { recursive: true });
  writeFileSync(join(top, path), data);
};
const read = (first = false) => treesOf(ID, [top], process.env, first);
const compare = async (from: Record<string, string>) => (await changesOf(ID, from, (await read())!, process.env))!;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "mshr-results-test-")));
  top = join(base, "notes");
  mkdirSync(top);
  had = process.env.MSHR_STATE_DIR;
  process.env.MSHR_STATE_DIR = join(base, "state");
  mkdirSync(workDir(ID), { recursive: true });
});
afterEach(() => {
  if (had === undefined) delete process.env.MSHR_STATE_DIR;
  else process.env.MSHR_STATE_DIR = had;
  rmSync(base, { recursive: true, force: true });
});

describe("a folder without Git", () => {
  it("shows what changed since the work was given, and leaves the folder alone", async () => {
    write("plan.md", "one\ntwo\n");
    write("old.csv", "a,b\n");
    const from = (await read(true))!;
    expect(readdirSync(top)).toEqual(["old.csv", "plan.md"]);
    expect(await changesOf(ID, from, (await read())!, process.env)).toBeNull();

    write("plan.md", "one\nthree\n");
    rmSync(join(top, "old.csv"));
    write("report/chart.png", PNG);
    write("report/.DS_Store", "x");
    write("node_modules/a/index.js", "x");
    // 에이전트가 도중에 저장소로 만들어도 견주던 것이 바뀌지 않는다.
    execFileSync("git", ["init", "-q"], { cwd: top });
    const { changes, sources } = await compare(from);
    expect(changes.files.map(({ path, how, kind }) => [path, how, kind])).toEqual([["old.csv", "deleted", "table"], ["plan.md", "changed", "doc"], ["report/chart.png", "added", "image"]]);
    expect(await sheetOf("plan.md", sources.get("plan.md")!)).toMatchObject({ old: [[{ text: "one" }], [{ text: "two" }]], now: [[{ text: "one" }], [{ text: "three" }]] });
    expect(await pageOf("old.csv", { changes, sources })).toEqual({ path: "old.csv", kind: "table", rows: [["a", "b"]] });
  });

  it("sees nothing where it did not look when the work was given", async () => {
    expect(await read()).toBeUndefined();
    expect(existsSync(join(workDir(ID), "kept"))).toBe(false);
  });

  it("does not copy files that are too large, but shows new ones", async () => {
    write("movie.mov", "");
    truncateSync(join(top, "movie.mov"), 60 << 20);
    const from = (await read(true))!;
    utimesSync(join(top, "movie.mov"), new Date(), new Date());
    write("new.txt", "hello\n");
    expect((await compare(from)).changes.files.map(({ path }) => path)).toEqual(["new.txt"]);
  });

  it("keeps the app's own folder out of a repository around it", async () => {
    execFileSync("git", ["init", "-q"], { cwd: base });
    top = join(workDir(ID), "results");
    mkdirSync(top);
    const from = (await read(true))!;
    write("report.md", "# Done\n");
    expect((await compare(from)).changes.files).toMatchObject([{ path: "report.md", kind: "doc" }]);
    expect(existsSync(join(base, ".git", "index"))).toBe(false);
  });
});

describe("sortOut", () => {
  const file = (path: string, more: Partial<Shown> = {}): Shown => ({ path, at: `/w/${path}`, name: path.split("/").at(-1)!, dir: "", how: "added", added: 1, removed: 0, binary: false, key: path, kind: kindOf(path, false), by: [], ...more });
  const changes = (...files: Shown[]): Changes => ({ added: 0, removed: 0, tasks: [], files });
  const wrote = (tasks: Record<string, string[]>) => new Map(Object.entries(tasks).map(([id, paths]) => [id, new Set(paths.map((path) => `/w/${path}`))]));
  const needs = new Map([["write", ["ask"]], ["check", ["write"]], ["ask", []]]);
  const see = (sorted: Changes) => sorted.files.map(({ path, step }) => (step ? `(${path})` : path));

  it("puts what other results were made from after them", () => {
    const all = changes(file("a.ts"), file("facts.md"), file("prices.csv"), file("report.md"));
    const by = wrote({ ask: ["facts.md", "prices.csv"], write: ["report.md"], check: [] });
    expect(see(sortOut(all, { wrote: by, needs, plain: false }))).toEqual(["report.md", "(facts.md)", "(prices.csv)", "a.ts"]);
    // 리드가 보고에서 부른 파일은 부른 순서로 먼저 온다.
    expect(see(sortOut(all, { wrote: by, needs, plain: false, said: "Open prices.csv, then report.md." }))).toEqual(["prices.csv", "report.md", "(facts.md)", "a.ts"]);
    // 누가 썼는지 모르면 모두 결과다.
    expect(see(sortOut(all, { wrote: new Map(), needs, plain: false }))).toEqual(["facts.md", "report.md", "prices.csv", "a.ts"]);
  });

  it("opens the code first in a repository, and the results elsewhere", () => {
    const [both, docs] = [changes(file("a.ts"), file("README.md")), changes(file("README.md"))];
    const first = (all: Changes, plain: boolean) => sortOut(all, { wrote: new Map(), needs, plain }).first;
    expect([first(both, false), first(both, true), first(docs, false), first(changes(file("a.ts")), true)]).toEqual([undefined, "README.md", "README.md", undefined]);
  });
});

describe("pageOf", () => {
  it("writes what the app reads", async () => {
    const from = (await read(true))!;
    write("report.md", "---\ntitle: x\n---\n# Tools\n\nPick **one** from [the prices](prices.csv). ![chart](img/chart%201.png) ![web](https://example.com/a.png) ![up](../../secret.png)\n\n| Tool | Price |\n|---|---|\n| A | `$20` |\n\n---\n\n- done\n");
    write("img/chart 1.png", PNG);
    write("img/other.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"/>');
    write("prices.csv", 'Tool,Price\n"A, B","says ""hi"""\nC,https://example.com/c\n');
    write("deck.pptx", "12345");
    const { changes, sources } = await compare(from);
    const pages = await Promise.all(["report.md", "prices.csv", "img/chart 1.png", "deck.pptx"].map((path) => pageOf(path, { changes, sources })));
    const files = pages[2]!.pictures!.map(({ file }) => file);
    expect(readFileSync(files[0]!).equals(PNG)).toBe(true);
    // src/features/results/wire.rs의 테스트가 이 파일을 읽는다.
    const text = files.reduce((text, file, i) => text.replaceAll(file, `/tmp/results/${i}`), JSON.stringify(pages.map((page) => ({ page })), null, 1)).replaceAll(top, "/work/notes");
    await expect(text + "\n").toMatchFileSnapshot("results.fixture.json");
    expect(await pageOf("none.md", { changes, sources })).toBeUndefined();
  });

  it("reads Korean tables saved by a spreadsheet, and says why it cannot show a picture", async () => {
    const from = (await read(true))!;
    write("a.csv", Buffer.from([0xb0, 0xa1, 0x2c, 0x31, 0x0a]));
    write("b.png", "not a picture");
    symlinkSync("/etc/hostname", join(top, "c.md"));
    write("d.md", "");
    const { changes, sources } = await compare(from);
    const see = (path: string) => pageOf(path, { changes, sources });
    expect((await see("a.csv"))!.rows).toEqual([["가", "1"]]);
    expect((await see("b.png"))!.note).toBe("This picture could not be shown here.");
    // 링크가 가리키는 파일은 읽지 않는다.
    expect(JSON.stringify((await see("c.md"))!.blocks)).toContain("/etc/hostname");
    expect((await see("d.md"))!.note).toBe("The file is empty.");
  });
});

it("reads tables with quotes, other separators and short rows", () => {
  expect(rowsOf('a,b\r\n"x\ny",2\n\n1\n', false)).toEqual([["a", "b"], ["x\ny", "2"], ["1", ""]]);
  expect(rowsOf("a;b\n1,5;2\n", false)).toEqual([["a", "b"], ["1,5", "2"]]);
  expect(rowsOf("a\tb,c\n", true)).toEqual([["a", "b,c"]]);
  expect(rowsOf("", false)).toEqual([]);
});

it("knows the size of a picture from its head", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 1, 0, 0, 0]);
  expect([sizeOf(PNG), sizeOf(jpeg), sizeOf(Buffer.from('<svg width="12px" height="8">'.padEnd(20))), sizeOf(Buffer.from("text"))]).toEqual([[3, 2], [30, 20], [12, 8], undefined]);
});
