import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedOf, changesOf, saidOf, sheetOf, treeOf } from "./changes.js";

let top: string;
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

  it("starts from nothing in a new repository, and says nothing outside one", async () => {
    rmSync(join(top, ".git"), { recursive: true });
    expect(await treeOf(top, process.env)).toBeUndefined();
    git("init", "-q");
    const base = await tree();
    write("b.ts", "one\n");
    expect(await since(base)).toMatchObject([{ path: "b.ts", how: "added", added: 1 }]);
  });

  it("writes what the app reads", async () => {
    // src/scene.rs의 테스트가 이 파일을 읽는다.
    const base = await tree();
    write("a.ts", numbered(30).replace("line 20\n", "line twenty\n").replace("line 25\n", ""));
    renameSync(join(top, "old name.ts"), join(top, "new name.ts"));
    write("logo.png", Buffer.from([0, 1]));
    const now = await tree();
    const changes = (await changesOf(top, base, now, process.env))!;
    const sheets = await Promise.all(changes.files.map((file) => sheetOf(top, base, now, file, process.env)));
    expect(changes.files.map((file) => file.path)).toEqual(["a.ts", "logo.png", "new name.ts"]);
    expect(sheets[1]).toMatchObject({ parts: [], note: expect.stringContaining("not a text file") });
    await expect(JSON.stringify([{ changes: { ...changes, root: "/work/shop" } }, { sheet: sheets[0] }], null, 1) + "\n").toMatchFileSnapshot("changes.fixture.json");
    expect(await changesOf(top, base, base, process.env)).toBeNull();
    expect(await changesOf(top, "0".repeat(40), now, process.env)).toBeNull();
    expect((await sheetOf(top, base, "0".repeat(40), changes.files[0]!, process.env)).note).toBe("This file could not be read.");
  });

  it("keeps folders together, and leaves very large changes until they are opened", async () => {
    const base = await tree();
    for (const dir of ["src", "src/cart"]) mkdirSync(join(top, dir), { recursive: true });
    write("src/a.ts", "one\n");
    write("src/cart/b.ts", "one\n");
    write("src/z.ts", numbered(2001));
    const { files } = (await changesOf(top, base, await tree(), process.env))!;
    expect(files.map((file) => [file.path, !!file.large])).toEqual([["src/a.ts", false], ["src/z.ts", true], ["src/cart/b.ts", false]]);
    write("src/a.ts", "two\n");
    const next = (await changesOf(top, base, await tree(), process.env))!.files;
    expect(next.map((file, i) => file.key === files[i]!.key)).toEqual([false, true, true]);
  });
});

describe("saidOf", () => {
  it("puts each note after what the user says, with the line it is about", () => {
    const note = { path: "src/a.ts", old: false, line: 3, quote: "const a = 1;", text: "Name this better" };
    expect(saidOf("Two things", [note, { ...note, old: true, quote: "", text: "Why did this go?" }])).toBe(
      "Two things\n\nsrc/a.ts:3\n> const a = 1;\n\nName this better\n\nsrc/a.ts:3 (before the change)\n\nWhy did this go?");
    expect(saidOf("", [note])).toMatch(/^src\/a\.ts:3\n/);
    expect(saidOf("Only this", [])).toBe("Only this");
  });
});
