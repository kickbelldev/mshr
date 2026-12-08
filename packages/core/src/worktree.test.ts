import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gcStore } from "./gc.js";
import { Store } from "./store.js";
import { applyWorktree, cleanRefPrefix, commitWorkspace, ensureWorktree, installPlan, parsePorcelainWorktrees, planApply, planRefPrefix, removeWorktree, retireWorktree, snapshotCommit, syncWorktree } from "./worktree.js";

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

  it("quotes drifted paths in the restore command", () => {
    const store = Store.init(root);
    const path = "dir with space/file.txt";
    mkdirSync(join(root, "dir with space"));
    writeFileSync(join(root, path), "before");
    const wt = ensureWorktree(store, { member: "m1", session: "s" }, []);
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).trim();
    writeFileSync(join(wt, path), "after");
    const plan = planApply(store, wt, base, commitWorkspace(wt, "edit", []), "test");
    if (!plan.ok) throw new Error(plan.error);
    writeFileSync(join(root, path), "drift");
    expect(installPlan(store, plan.plan)).toMatchObject({
      ok: false, error: expect.stringContaining(`git restore --source=${planRefPrefix(store.root)}/test/after --worktree -- 'dir with space/file.txt'`),
    });
  });

  it("takes the initial worktree snapshot under the main tree lock", () => {
    const store = Store.init(root);
    const lock = vi.spyOn(store, "withTreeLock");
    ensureWorktree(store, { member: "m1", session: "s" }, []);
    expect(lock).toHaveBeenCalledOnce();
  });

  it("uses independent git indexes for concurrent snapshots in the same millisecond", async () => {
    const store = Store.init(root);
    git("config", "filter.capture.clean", 'echo "$GIT_INDEX_FILE" >> .mshr/indexes; cat');
    writeFileSync(join(root, ".gitattributes"), "new.txt filter=capture\n");
    writeFileSync(join(root, "new.txt"), "new");
    // Worker threads share the PID. Freeze the timestamp and capture each index used by git add.
    const source = `
      import { workerData, parentPort } from "node:worker_threads";
      import { Store } from "${new URL("../dist/store.js", import.meta.url)}";
      import { snapshotCommit } from "${new URL("../dist/worktree.js", import.meta.url)}";
      Date.now = () => 42;
      parentPort.postMessage(snapshotCommit(new Store(workerData)));
    `;
    const snapshot = () => new Promise<string>((resolve, reject) => {
      const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(source)}`), { workerData: store.root });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    const snapshots = await Promise.allSettled([snapshot(), snapshot()]);
    for (const outcome of snapshots) {
      if (outcome.status === "rejected") throw outcome.reason;
      expect(git("show", `${outcome.value}:new.txt`)).toBe("new");
    }
    expect(new Set(readFileSync(join(store.dir, "indexes"), "utf8").trim().split("\n")).size).toBe(2);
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

  it("parses NUL-delimited worktree paths cleanly and marks plain porcelain output inexact", () => {
    const withNewlineAttr = `/tmp/wt\nlocked archive`;
    expect(parsePorcelainWorktrees(`worktree ${withNewlineAttr}\0HEAD abc\0detached\0\0`, true)).toEqual({
      paths: [withNewlineAttr],
      exact: true,
    });
    expect(parsePorcelainWorktrees(`worktree ${withNewlineAttr}\nHEAD abc\ndetached\n\n`, false)).toEqual({
      paths: ["/tmp/wt"],
      exact: false,
    });
    expect(parsePorcelainWorktrees("worktree /tmp/wt-ok\nHEAD abc\nbranch refs/heads/main\n\n", false)).toEqual({
      paths: ["/tmp/wt-ok"],
      exact: false,
    });
  });

  it("treats pre-upgrade clean worktrees tracked by legacy unscoped clean refs as clean on retire", () => {
    const store = Store.init(root);
    const wt = ensureWorktree(store, { member: "m-legacy", session: "s-legacy-clean" }, []);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).trim();
    const scopedRef = `${cleanRefPrefix(store.root)}/${basename(wt)}`;
    const legacyRef = `refs/mshr/clean/${basename(wt)}`;
    git("update-ref", legacyRef, head);
    git("update-ref", "-d", scopedRef);

    expect(retireWorktree(store, wt, [])).toBeUndefined();
    expect(gcStore(store, { dryRun: true }).keptRefs).toEqual([]);
    expect(git("for-each-ref", "--format=%(refname)", legacyRef)).toBe("");

    // 미반영 작업이 있을 때는 기존처럼 kept ref로 보존하고 은퇴한 worktree의 legacy ref는 치운다
    const dirty = ensureWorktree(store, { member: "m-legacy-dirty", session: "s-legacy-dirty" }, []);
    const dirtyHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dirty, encoding: "utf8" }).trim();
    const dirtyScoped = `${cleanRefPrefix(store.root)}/${basename(dirty)}`;
    const dirtyLegacy = `refs/mshr/clean/${basename(dirty)}`;
    git("update-ref", dirtyLegacy, dirtyHead);
    git("update-ref", "-d", dirtyScoped);
    writeFileSync(join(dirty, "a.txt"), "uncommitted pre-upgrade work\n");

    const keptCommit = retireWorktree(store, dirty, []);
    expect(keptCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(gcStore(store, { dryRun: true }).keptRefs).toEqual([expect.stringContaining(keptCommit!)]);
    expect(git("for-each-ref", "--format=%(refname)", dirtyLegacy)).toBe("");
    gcStore(store, { kept: true });

    // 구형 clean ref가 있는 worktree를 syncWorktree로 맞춘 뒤 종료하면 legacy ref도 이관되어 남지 않는다
    const syncedWt = ensureWorktree(store, { member: "m-legacy-sync", session: "s-legacy-sync" }, []);
    const syncHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: syncedWt, encoding: "utf8" }).trim();
    const syncScoped = `${cleanRefPrefix(store.root)}/${basename(syncedWt)}`;
    const syncLegacy = `refs/mshr/clean/${basename(syncedWt)}`;
    git("update-ref", syncLegacy, syncHead);
    git("update-ref", "-d", syncScoped);

    const synced = syncWorktree(store, syncedWt, []);
    expect(synced.leftover).toBeUndefined();
    expect(git("for-each-ref", "--format=%(refname)", syncScoped)).toBe(syncScoped);
    expect(git("for-each-ref", "--format=%(refname)", syncLegacy)).toBe("");

    expect(retireWorktree(store, syncedWt, [])).toBeUndefined();
    expect(gcStore(store, { dryRun: true, kept: true }).keptRefs).toEqual([]);
    expect(git("for-each-ref", "--format=%(refname)", syncScoped)).toBe("");
    expect(git("for-each-ref", "--format=%(refname)", syncLegacy)).toBe("");
  });
});
