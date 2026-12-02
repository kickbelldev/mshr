import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "./store.js";
import { applyWorktree, ensureWorktree, removeWorktree, snapshotCommit, syncWorktree } from "./worktree.js";

let root: string;
let cache: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-wt-"));
  cache = mkdtempSync(join(tmpdir(), "mshr-wtc-"));
  process.env.MSHR_WORKTREES = cache;
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  writeFileSync(join(root, "a.txt"), "one\n");
  git("add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(root, "node_modules", "dep", "index.js"), "x");
});
afterEach(() => {
  delete process.env.MSHR_WORKTREES;
  rmSync(root, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe("member worktrees", () => {
  it("syncs uncommitted main-tree state in and applies only the member's changes back", () => {
    const store = Store.init(root);
    writeFileSync(join(root, "b.txt"), "new in main, uncommitted\n");
    const wt = ensureWorktree(store, { member: "m1", session: "s" }, ["node_modules"]);
    expect(existsSync(join(wt, "node_modules", "dep", "index.js"))).toBe(true);
    const { base } = syncWorktree(store, wt, ["node_modules"]);
    expect(readFileSync(join(wt, "b.txt"), "utf8")).toContain("uncommitted");

    // 멤버가 일하는 동안 본 트리에서 다른 파일이 바뀐다
    writeFileSync(join(wt, "a.txt"), "one\ntwo\n");
    writeFileSync(join(wt, "c.txt"), "made by m1\n");
    writeFileSync(join(root, "b.txt"), "changed by someone else\n");

    const r = applyWorktree(store, wt, base, "task", ["node_modules"]);
    expect(r).toMatchObject({ ok: true, files: ["a.txt", "c.txt"] });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(join(root, "c.txt"), "utf8")).toBe("made by m1\n");
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("changed by someone else\n");
    // 사용자의 HEAD와 인덱스는 그대로
    expect(git("log", "--oneline").split("\n")).toHaveLength(1);
    expect(git("diff", "--cached", "--name-only")).toBe("");
  });

  it("refuses a conflicting change without touching the main tree, and sets leftovers aside", () => {
    const store = Store.init(root);
    const wt = ensureWorktree(store, { member: "m1", session: "s" }, []);
    const { base } = syncWorktree(store, wt, []);
    writeFileSync(join(wt, "a.txt"), "member version\n");
    writeFileSync(join(root, "a.txt"), "main version\n");
    const r = applyWorktree(store, wt, base, "task", []);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/a\.txt/);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("main version\n");

    writeFileSync(join(wt, "a.txt"), "half done\n");
    const again = syncWorktree(store, wt, []);
    expect(again.leftover).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(wt, "a.txt"), "utf8")).toBe("main version\n");
    expect(again.base).not.toBe(base);
  });

  it("snapshots without .mshr and removes worktrees", () => {
    const store = Store.init(root);
    const snap = snapshotCommit(store);
    const files = execFileSync("git", ["ls-tree", "-r", "--name-only", snap], { cwd: root, encoding: "utf8" });
    expect(files).not.toContain(".mshr");
    expect(files).not.toContain("node_modules");
    const wt = ensureWorktree(store, { member: "m2", session: "s" }, []);
    removeWorktree(store, wt);
    expect(existsSync(wt)).toBe(false);
  });
});
