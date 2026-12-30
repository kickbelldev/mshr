import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { treeOf } from "@mshr/core";
import { byTask, changedOf, changesOf as changesIn, saidOf, sheetOf } from "./changes.js";
import { treesOf as treesIn } from "../../entities/work/folders.js";

let top: string;
const ID = "20261230120000-abcd";
const treesOf = (folders: string[], env: NodeJS.ProcessEnv, first?: boolean) => treesIn(ID, folders, env, first);
const changesOf = (base: Record<string, string>, now: Record<string, string>, env: NodeJS.ProcessEnv) => changesIn(ID, base, now, env);
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: top, encoding: "utf8" });
const write = (path: string, text: string | Buffer) => writeFileSync(join(top, path), text);
const tree = async () => (await treeOf(top, process.env))!;
const since = async (base: string) => (await changedOf(top, base, await tree(), process.env)).map(({ key: _, ...file }) => file);
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join("");

beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "mshr-changes-")));
  git("init", "-q");
  write(".gitignore", "dist\n");
  write("a.ts", numbered(30));
  write("old name.ts", numbered(12));
  git("add", "-A");
  git("commit", "-qm", "first");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

describe("changes", () => {
  it("shows only what changed after the work was given, whatever was already edited or committed later", async () => {
    write("a.ts", `mine\n${numbered(30)}`);
    write("notes.txt", "mine\n");
    git("add", "notes.txt");
    const index = readFileSync(join(top, ".git/index"));
    const base = await tree();
    expect(await since(base)).toEqual([]);

    write("a.ts", `mine\n${numbered(29)}line thirty\n`);
    write("새 파일.ts", "one\ntwo\n");
    renameSync(join(top, "old name.ts"), join(top, "new name.ts"));
    rmSync(join(top, "notes.txt"));
    write("logo.png", Buffer.from([0, 1, 2, 0]));
    mkdirSync(join(top, "dist"));
    mkdirSync(join(top, ".mshr"));
    write("dist/out.js", "built");
    write(".mshr/state.json", "{}");
    const changed = [
      { path: "a.ts", how: "changed", added: 1, removed: 1, binary: false },
      { path: "logo.png", how: "added", added: 0, removed: 0, binary: true },
      { path: "new name.ts", from: "old name.ts", how: "renamed", added: 0, removed: 0, binary: false },
      { path: "notes.txt", how: "deleted", added: 0, removed: 1, binary: false },
      { path: "새 파일.ts", how: "added", added: 2, removed: 0, binary: false },
    ];
    expect(await since(base)).toEqual(changed);
    // 사용자의 인덱스는 그대로다.
    expect(readFileSync(join(top, ".git/index")).equals(index)).toBe(true);
    git("add", "-A", "--", ".", ":!.mshr");
    git("commit", "-qm", "second");
    expect(await since(base)).toEqual(changed);
  });

  it("sees an edit made in the same second as the last git add, even one of the same length", async () => {
    const base = await tree();
    // 초가 막 바뀐 때에 넣고 고쳐, 두 일이 같은 초에 들게 한다.
    await new Promise((done) => setTimeout(done, 1020 - (Date.now() % 1000)));
    write("b.ts", "1\n");
    git("add", "b.ts");
    write("b.ts", "2\n");
    await new Promise((done) => setTimeout(done, 1100));
    expect(git("diff", base, await tree(), "--", "b.ts")).toContain("+2");
  });

  it("starts from nothing in a new repository, and says nothing outside one", async () => {
    rmSync(join(top, ".git"), { recursive: true });
    expect(await treeOf(top, process.env)).toBeUndefined();
    git("init", "-q");
    const base = await tree();
    write("b.ts", "one\n");
    expect(await since(base)).toMatchObject([{ path: "b.ts", how: "added", added: 1 }]);
  });

  it("writes what the app reads", async () => {
    // src/features/results/wire.rs의 테스트가 이 파일을 읽는다.
    const base = await tree();
    write("a.ts", numbered(30).replace("line 20\n", "line twenty\n").replace("line 25\n", ""));
    renameSync(join(top, "old name.ts"), join(top, "new name.ts"));
    write("logo.png", Buffer.from([0, 1]));
    const now = await tree();
    const between = (from: string, to: string) => changesOf({ [top]: from }, { [top]: to }, process.env);
    const { changes, sources } = (await between(base, now))!;
    const sheets = await Promise.all(changes.files.map(({ path }) => sheetOf(path, sources.get(path)!)));
    expect(changes.files.map((file) => file.path)).toEqual(["a.ts", "logo.png", "new name.ts"]);
    expect(sheets[1]).toMatchObject({ parts: [], note: expect.stringContaining("not a text file") });
    const given = byTask(changes, new Map([["count", new Set([join(top, "a.ts")])]]), () => "Count again");
    await expect(JSON.stringify([{ changes: given }, { sheet: sheets[0] }], null, 1).replaceAll(top, "/work/shop") + "\n").toMatchFileSnapshot("changes.fixture.json");
    expect(await between(base, base)).toBeNull();
    expect(await between("0".repeat(40), now)).toBeNull();
    expect((await sheetOf("a.ts", { ...sources.get("a.ts")!, now: "0".repeat(40) })).note).toBe("This file could not be read.");
  });

  it("sorts the files by the tasks that changed them, and says which it does not know", async () => {
    const base = await tree();
    for (const name of ["a.ts", "b.ts", "c.ts"]) write(name, "one\n");
    const { changes } = (await changesOf({ [top]: base }, { [top]: await tree() }, process.env))!;
    const wrote = (tasks: Record<string, string[]>) => new Map(Object.entries(tasks).map(([id, names]) => [id, new Set(names.map((name) => join(top, name)))]));
    const see = (tasks: Record<string, string[]>) => byTask(changes, wrote(tasks), (id) => id.toUpperCase());
    // 고쳤다가 되돌린 파일은 바뀐 것이 없고, 아무것도 남기지 않은 태스크는 나오지 않는다.
    const { files, tasks } = see({ two: ["b.ts", "gone.ts"], one: ["a.ts", "b.ts"], none: ["gone.ts"] });
    expect(files.map(({ path, by }) => [path, by])).toEqual([["a.ts", ["one"]], ["b.ts", ["two", "one"]], ["c.ts", [""]]]);
    expect(tasks).toEqual([
      { id: "two", title: "TWO", added: 1, removed: 0 }, { id: "one", title: "ONE", added: 2, removed: 30 }, { id: "", title: "No task recorded", added: 1, removed: 0 },
    ]);
    // 하나뿐이면 고를 것이 없다.
    expect(see({}).tasks).toEqual([]);
    expect(see({ one: ["a.ts", "b.ts", "c.ts"] }).tasks).toEqual([]);
  });

  it("puts what changed in several repositories in one list, and counts a repository once", async () => {
    const web = realpathSync(mkdtempSync(join(tmpdir(), "mshr-changes-web-")));
    const notes = realpathSync(mkdtempSync(join(tmpdir(), "mshr-changes-notes-")));
    execFileSync("git", ["init", "-q"], { cwd: web });
    mkdirSync(join(top, "docs"));
    const folders = [top, join(top, "docs"), web, notes];
    const base = (await treesOf(folders, process.env))!;
    expect(Object.keys(base)).toEqual([top, join(top, "docs"), web]);
    write("a.ts", "one\n");
    expect((await changesOf(base, (await treesOf(folders, process.env))!, process.env))!.changes.files).toMatchObject([{ path: "a.ts", dir: "" }]);

    writeFileSync(join(web, "a.ts"), "two\n");
    const { changes, sources } = (await changesOf(base, (await treesOf(folders, process.env))!, process.env))!;
    const [here, there] = [top, web].map((dir) => `${basename(dir)}/a.ts`) as [string, string];
    expect(changes.files.map(({ path }) => path).sort()).toEqual([here, there].sort());
    expect(changes).toMatchObject({ added: 2, removed: 30 });
    expect(sources.get(there)).toMatchObject({ top: web, file: { path: "a.ts" } });
    expect(await sheetOf(there, sources.get(there)!)).toMatchObject({ path: there, old: [], now: [[{ text: "two" }]] });
    for (const dir of [web, notes]) rmSync(dir, { recursive: true, force: true });
  });

  it("keeps folders together, and leaves very large changes until they are opened", async () => {
    const base = await tree();
    for (const dir of ["src", "src/cart"]) mkdirSync(join(top, dir), { recursive: true });
    write("src/a.ts", "one\n");
    write("src/cart/b.ts", "one\n");
    write("src/z.ts", numbered(2001));
    const { files } = (await changesOf({ [top]: base }, { [top]: await tree() }, process.env))!.changes;
    expect(files.map((file) => [file.path, !!file.large])).toEqual([["src/a.ts", false], ["src/z.ts", true], ["src/cart/b.ts", false]]);
    write("src/a.ts", "two\n");
    const next = (await changesOf({ [top]: base }, { [top]: await tree() }, process.env))!.changes.files;
    expect(next.map((file, i) => file.key === files[i]!.key)).toEqual([false, true, true]);
  });
});

describe("saidOf", () => {
  it("puts each note after what the user says, with the line it is about", () => {
    const note = { path: "src/a.ts", old: false, line: 3, cell: null, quote: "const a = 1;", text: "Name this better" };
    expect(saidOf("Two things", [note, { ...note, old: true, quote: "", text: "Why did this go?" }])).toBe(
      "Two things\n\nsrc/a.ts:3\n> const a = 1;\n\nName this better\n\nsrc/a.ts:3 (before the change)\n\nWhy did this go?");
    expect(saidOf("", [note])).toMatch(/^src\/a\.ts:3\n/);
    expect(saidOf("Only this", [])).toBe("Only this");
    // 글은 고른 글로, 표는 칸의 이름으로 가리킨다.
    expect(saidOf("", [{ ...note, path: "report.md", line: null, quote: "one\ntwo" }])).toBe("report.md\n> one\n> two\n\nName this better");
    expect(saidOf("", [{ ...note, path: "prices.csv", line: null, cell: "row 3, Price", quote: "$20" }])).toMatch(/^prices\.csv \(row 3, Price\)\n> \$20\n/);
  });
});
