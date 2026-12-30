import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { graphRoot, Store } from "@mshr/core";
import "./index.js";
import { applyTrees, branchTrees, catchUp, freshen, makeTrees, removeWork, tidyTrees } from "./work-trees.js";
import { newWorkId, placesOf, readWork, saveWork, workDir, workGraph, type Work } from "./works.js";

let dir: string;
const env = { ...process.env, GIT_AUTHOR_NAME: "나", GIT_AUTHOR_EMAIL: "me@localhost", GIT_COMMITTER_NAME: "나", GIT_COMMITTER_EMAIL: "me@localhost" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["pipe", "pipe", "pipe"] }).trim();
const write = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));
const read = (path: string) => readFileSync(path, "utf8");
const lines = (changed: Record<number, string> = {}) => Array.from({ length: 20 }, (_, i) => `${changed[i + 1] ?? i + 1}\n`).join("");
function repo(name: string): string {
  const path = join(dir, name);
  write(join(path, "a.txt"), lines());
  write(join(path, ".gitignore"), "node_modules\n.env\ndata\n");
  git(path, "init", "-q", "-b", "main");
  git(path, "add", "-A");
  git(path, "commit", "-qm", "first");
  return path;
}
async function begin(...folders: string[]): Promise<Work> {
  const id = newWorkId();
  return saveWork({ id, folders, text: "", at: Date.now(), trees: await makeTrees(id, folders, env) });
}
const keep = (work: Work, trees: Work["trees"]) => saveWork({ ...work, trees });

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-trees-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
  vi.stubEnv("MSHR_GRAPH", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("a work's own worktrees", () => {
  it("start from what is in the folder now, and leave the folder alone", async () => {
    const api = repo("api");
    write(join(api, "a.txt"), lines({ 1: "mine" }));
    write(join(api, "new.txt"), "untracked\n");
    git(api, "add", "a.txt");
    const before = git(api, "status", "--porcelain");
    const work = await begin(api);
    const [place] = placesOf(work) as [string];
    expect(place).toBe(join(workDir(work.id), "trees/api"));
    expect([read(join(place, "a.txt")), read(join(place, "new.txt"))]).toEqual([lines({ 1: "mine" }), "untracked\n"]);
    // 커밋하지 않은 것은 여기서도 커밋하지 않은 수정이다.
    expect([git(place, "rev-parse", "HEAD"), git(place, "status", "--porcelain")]).toEqual([git(api, "rev-parse", "HEAD"), "M a.txt\n?? new.txt"]);
    expect([git(api, "status", "--porcelain"), git(api, "branch", "--list")]).toEqual([before, "* main"]);
    // 지도는 어디서 부르든 worktree에서 일한다.
    expect(graphRoot(dir, workGraph(work.id))).toBe(place);
    expect(readWork(work.id)).toEqual(work);
  });

  it("bring what Git does not hold: dependencies, .env and what the repository asks for", async () => {
    const api = repo("api");
    write(join(api, "node_modules/left/index.js"), "left");
    symlinkSync("../packages/core", join(api, "node_modules/core"));
    write(join(api, "packages/core/index.js"), "core");
    write(join(api, "packages/web/node_modules/right/index.js"), "right");
    write(join(api, ".env"), "KEY=1");
    write(join(api, "data/big.bin"), "data");
    write(join(api, "data/skip.txt"), "skip");
    write(join(api, "sample.csv"), "x".repeat(5 << 20));
    const [bare] = placesOf(await begin(api)) as [string];
    expect([".env", "node_modules/left/index.js", "packages/web/node_modules/right/index.js", "sample.csv"].filter((path) => !existsSync(join(bare, path)))).toEqual([]);
    expect(existsSync(join(bare, "data"))).toBe(false);
    // 저장소 안의 패키지로 가는 링크는 worktree의 것을 가리킨다.
    write(join(bare, "packages/core/index.js"), "changed");
    expect(read(join(bare, "node_modules/core/index.js"))).toBe("changed");
    expect(lstatSync(join(bare, "node_modules")).isSymbolicLink()).toBe(false);

    write(join(api, ".worktreeinclude"), "data/*.bin\n");
    const [asked] = placesOf(await begin(api)) as [string];
    expect([existsSync(join(asked, "data/big.bin")), existsSync(join(asked, "data/skip.txt"))]).toEqual([true, false]);
  });

  it("keep repositories side by side, share one between its folders, and skip what is not one", async () => {
    const [api, other] = [repo("api"), repo("x/api")];
    const [sub, notes] = [join(api, "packages/web"), join(dir, "notes")];
    write(join(sub, "b.txt"), "b");
    mkdirSync(notes);
    const fresh = join(dir, "fresh");
    mkdirSync(fresh);
    git(fresh, "init", "-q");
    const work = await begin(sub, other, notes, api, fresh);
    const trees = join(workDir(work.id), "trees");
    expect(placesOf(work)).toEqual([join(trees, "api/packages/web"), join(trees, "api-2"), notes, join(trees, "api"), fresh]);
    expect(work.trees).toHaveLength(2);
  });

  it("put changes into the folder as edits, on top of what the user did meanwhile", async () => {
    const [api, web] = [repo("api"), repo("web")];
    write(join(api, "a.txt"), lines({ 1: "mine" }));
    let work = await begin(api, web);
    const [one, two] = placesOf(work) as [string, string];
    write(join(one, "a.txt"), lines({ 1: "mine", 10: "work" }));
    write(join(one, "made.txt"), "made\n");
    rmSync(join(two, "a.txt"));
    write(join(api, "a.txt"), lines({ 1: "mine", 20: "later" }));
    const first = await applyTrees(work, env);
    expect(first).toMatchObject({ files: ["api/a.txt", "api/made.txt", "web/a.txt"], clashes: [] });
    expect([read(join(api, "a.txt")), read(join(api, "made.txt")), existsSync(join(web, "a.txt"))]).toEqual([lines({ 1: "mine", 10: "work", 20: "later" }), "made\n", false]);
    expect(git(api, "status", "--porcelain")).toBe("M a.txt\n?? made.txt");

    // 넣은 뒤에 더 고친 것만 다시 넣는다. 사용자가 그새 되돌린 것은 되살리지 않는다.
    work = keep(work, first.trees);
    rmSync(join(api, "made.txt"));
    write(join(one, "a.txt"), lines({ 1: "mine", 10: "work", 5: "more" }));
    const again = await applyTrees(work, env);
    expect(again.files).toEqual(["api/a.txt"]);
    expect([read(join(api, "a.txt")), existsSync(join(api, "made.txt"))]).toEqual([lines({ 1: "mine", 5: "more", 10: "work", 20: "later" }), false]);
    expect(await applyTrees(keep(work, again.trees), env)).toMatchObject({ files: [], clashes: [] });
  });

  it("write nothing when both changed the same place, and take it after the worktree catches up", async () => {
    const [api, web] = [repo("api"), repo("web")];
    let work = await begin(api, web);
    const [one, two] = placesOf(work) as [string, string];
    write(join(one, "a.txt"), lines({ 10: "work" }));
    write(join(two, "a.txt"), lines({ 3: "work" }));
    write(join(api, "a.txt"), lines({ 10: "mine", 1: "top" }));
    expect(await applyTrees(work, env)).toMatchObject({ files: [], clashes: ["api/a.txt"], trees: work.trees });
    expect([read(join(api, "a.txt")), read(join(web, "a.txt"))]).toEqual([lines({ 10: "mine", 1: "top" }), lines()]);

    const caught = await catchUp(work, env);
    expect(caught.clashes).toEqual(["api/a.txt"]);
    work = keep(work, caught.trees);
    expect(read(join(one, "a.txt"))).toMatch(/^top\n[^]*<<<<<<< .*\nmine\n=======\nwork\n>>>>>>> /);
    write(join(one, "a.txt"), lines({ 1: "top", 10: "mine and work" }));
    expect(await applyTrees(work, env)).toMatchObject({ files: ["api/a.txt", "web/a.txt"], clashes: [] });
    expect(read(join(api, "a.txt"))).toBe(lines({ 1: "top", 10: "mine and work" }));
  });

  it("does not write over a file the user made in the meantime, even one too large to compare", async () => {
    const [web, api] = [repo("web"), repo("api")];
    const work = await begin(web, api);
    write(join(placesOf(work)[0]!, "a.txt"), "work\n");
    write(join(placesOf(work)[1]!, "big.txt"), "work\n");
    write(join(api, "big.txt"), "x".repeat(5 << 20));
    expect(await applyTrees(work, env)).toMatchObject({ files: [], clashes: ["api/big.txt"], trees: work.trees });
    expect([read(join(api, "big.txt")).length, read(join(web, "a.txt"))]).toEqual([5 << 20, lines()]);
  });

  it("does not take a submodule it could not bring for its own change", async () => {
    const [api, lib] = [repo("api"), repo("lib")];
    git(api, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "lib");
    git(api, "commit", "-qm", "lib");
    write(join(api, "lib/a.txt"), "moved\n");
    git(join(api, "lib"), "commit", "-qam", "moved");
    const moved = git(join(api, "lib"), "rev-parse", "HEAD");
    const work = await begin(api);
    expect(await applyTrees(work, env)).toMatchObject({ files: [], clashes: [] });
    write(join(placesOf(work)[0]!, "a.txt"), "work\n");
    expect(await applyTrees(work, env)).toMatchObject({ files: ["a.txt"], clashes: [] });
    expect([read(join(api, "a.txt")), git(join(api, "lib"), "rev-parse", "HEAD")]).toEqual(["work\n", moved]);
  });

  it("make a branch with only this work's changes, without the user's own edits", async () => {
    const api = repo("api");
    write(join(api, "a.txt"), lines({ 1: "mine" }));
    const work = await begin(api);
    const [place] = placesOf(work) as [string];
    write(join(place, "a.txt"), lines({ 1: "mine", 10: "work" }));
    const made = await branchTrees(work, "Search, 설명까지!", env);
    expect(made).toMatchObject({ branch: "mshr/search-설명까지", files: ["a.txt"], clashes: [] });
    expect(git(api, "show", `${made.branch}:a.txt`)).toBe(lines({ 10: "work" }).trim());
    expect(git(api, "log", "--format=%an %s", made.branch)).toBe("나 Search, 설명까지!\n나 first");
    expect([git(api, "branch", "--show-current"), git(api, "status", "--porcelain")]).toEqual(["main", "M a.txt"]);
    expect((await branchTrees(work, "Search, 설명까지!", env)).branch).toBe("mshr/search-설명까지-2");
    // 이어서 할 때 브랜치에 넣은 것이 worktree에서 사라지지 않고, 원래 폴더에도 마저 넣을 수 있다.
    const branched = keep(work, made.trees);
    expect(await freshen(branched, env)).toEqual(made.trees);
    expect((await applyTrees(branched, env)).files).toEqual(["a.txt"]);
    expect(read(join(api, "a.txt"))).toBe(lines({ 1: "mine", 10: "work" }));

    // 커밋하지 않은 수정 위에 이어 고친 것은 그 수정 없이 브랜치에 담을 수 없다.
    write(join(place, "a.txt"), lines({ 1: "mine and work" }));
    expect(await branchTrees(work, "x", env)).toMatchObject({ files: [], clashes: ["a.txt"] });
    expect(git(api, "branch", "--list", "mshr/x")).toBe("");
  });

  it("start over from the folder once everything is taken, so new work is not done on old code", async () => {
    const api = repo("api");
    let work = await begin(api);
    const [place] = placesOf(work) as [string];
    write(join(place, "a.txt"), lines({ 10: "work" }));
    write(join(place, "made.txt"), "made\n");
    write(join(api, "a.txt"), lines({ 20: "later" }));
    // 아직 넣지 않은 것이 있으면 그대로 둔다.
    expect(await freshen(work, env)).toEqual(work.trees);

    work = keep(work, (await applyTrees(work, env)).trees);
    rmSync(join(api, "made.txt"));
    git(api, "commit", "-qam", "took it");
    work = keep(work, await freshen(work, env));
    expect([read(join(place, "a.txt")), existsSync(join(place, "made.txt"))]).toEqual([lines({ 10: "work", 20: "later" }), false]);
    expect([git(place, "rev-parse", "HEAD"), git(place, "status", "--porcelain")]).toEqual([git(api, "rev-parse", "HEAD"), ""]);
    expect(await applyTrees(work, env)).toMatchObject({ files: [], clashes: [] });

    // 내용은 그대로이고 커밋만 했을 때도.
    write(join(place, "a.txt"), lines({ 1: "more" }));
    work = keep(work, (await applyTrees(work, env)).trees);
    git(api, "commit", "-qam", "took more");
    await freshen(work, env);
    expect([git(place, "rev-parse", "HEAD"), git(place, "status", "--porcelain")]).toEqual([git(api, "rev-parse", "HEAD"), ""]);
  });

  it("clear away only what is all taken and old", async () => {
    const api = repo("api");
    let work = await begin(api);
    const [place] = placesOf(work) as [string];
    const later = Date.now() + 8 * 24 * 3_600_000;
    write(join(place, "a.txt"), lines({ 10: "work" }));
    expect(await tidyTrees(work, env, later)).toBe(false);
    work = keep(work, (await applyTrees(work, env)).trees);
    expect(await tidyTrees(work, env)).toBe(false);
    write(join(place, "a.txt"), lines({ 11: "more" }));
    expect(await tidyTrees(work, env, later)).toBe(false);
    work = keep(work, (await applyTrees(work, env)).trees);
    expect(await tidyTrees(work, env, later)).toBe(true);
    expect([existsSync(place), git(api, "worktree", "list").split("\n").length, git(api, "for-each-ref", "refs/mshr")]).toEqual([false, 1, ""]);
    expect(read(join(api, "a.txt"))).toBe(lines({ 11: "more" }));
  });
});

it("removes a work with its copy, and leaves the user's folder alone", async () => {
  const api = repo("api");
  const work = await begin(api);
  write(join(placesOf(work)[0]!, "a.txt"), lines({ 10: "work" }));
  await removeWork(work, env);
  expect([existsSync(workDir(work.id)), readWork(work.id), git(api, "worktree", "list").split("\n").length, git(api, "for-each-ref", "refs/mshr")]).toEqual([false, undefined, 1, ""]);
  expect(read(join(api, "a.txt"))).toBe(lines());
});

it("keeps the lock out of the user's git status", () => {
  const api = repo("api");
  new Store(api, workGraph(newWorkId())).withTreeLock(() => {});
  expect(git(api, "status", "--porcelain")).toBe("");
});
