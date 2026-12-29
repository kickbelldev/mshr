import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedOf, changesOf, treeOf, treesOf } from "./changes.js";

let top: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: top, encoding: "utf8" });
const write = (path: string, text: string | Buffer) => writeFileSync(join(top, path), text);
const tree = async () => (await treeOf(top, process.env))!;
const since = async (base: string) => changedOf(top, base, await tree(), process.env);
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
    const between = (from: string, to: string, at?: string) => changesOf({ [top]: from }, { [top]: to }, at, process.env);
    const changes = (await between(base, now))!;
    expect(changes.shown.path).toBe("a.ts");
    await expect(JSON.stringify({ changes }, null, 1).replaceAll(top, "/work/shop") + "\n").toMatchFileSnapshot("changes.fixture.json");
    expect((await between(base, now, join(top, "logo.png")))!.shown).toMatchObject({ parts: [], note: expect.stringContaining("not a text file") });
    expect(await between(base, base)).toBeNull();
    expect(await between("0".repeat(40), now)).toBeNull();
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
    expect((await changesOf(base, (await treesOf(folders, process.env))!, undefined, process.env))!.files).toMatchObject([{ path: "a.ts", at: join(top, "a.ts") }]);

    writeFileSync(join(web, "a.ts"), "two\n");
    const both = (await changesOf(base, (await treesOf(folders, process.env))!, join(web, "a.ts"), process.env))!;
    expect(both.files.map(({ path, repo }) => [path, repo])).toEqual(expect.arrayContaining([["a.ts", top.split("/").at(-1)], ["a.ts", web.split("/").at(-1)]]));
    expect(both).toMatchObject({ added: 2, removed: 30, shown: { at: join(web, "a.ts"), old: [] } });
    for (const dir of [web, notes]) rmSync(dir, { recursive: true, force: true });
  });
});
