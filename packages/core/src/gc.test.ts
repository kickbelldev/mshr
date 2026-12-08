import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimNext } from "./agent.js";
import { transition } from "./assign.js";
import { runWorker } from "./engine.js";
import { gcStore } from "./gc.js";
import { updateMember } from "./session.js";
import { deriveState } from "./state.js";
import { assertValidGraphName, graphName, InvalidGraphNameError, physical, Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { cleanRefPrefix, keptRefPrefix, planRefPrefix } from "./worktree.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

let root: string;
let outside: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const refs = (prefix = "refs/mshr") => git("for-each-ref", "--format=%(refname)", prefix).split("\n").filter(Boolean).sort();

const graph: GraphSpec = {
  version: 1,
  nodes: {
    build: { run: "echo build", inputs: [] },
    review: { agent: "review it", needs: ["build"] },
    other: { agent: "other work" },
  },
};

/** 나이를 now 기준 days일 전으로. */
const age = (path: string, days: number) => {
  const t = new Date(NOW - days * DAY);
  utimesSync(path, t, t);
};
const write = (path: string, text = "x", days?: number) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  if (days !== undefined) age(path, days);
};

async function planned(store: Store, spec: GraphSpec = graph): Promise<void> {
  store.append({ type: "plan", graph: spec });
  await runWorker(store, { pollMs: 20 });
}

/** 이름 있는 그래프를 만든다 (MSHR_GRAPH를 건드리지 않고). */
function namedStore(name: string): Store {
  const s = new Store(physical(root), name);
  mkdirSync(join(s.dir, "runs"), { recursive: true });
  mkdirSync(join(s.dir, "cache"), { recursive: true });
  writeFileSync(s.eventsPath, "");
  return s;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-gc-"));
  outside = mkdtempSync(join(tmpdir(), "mshr-gc-wt-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("gcStore: cache and runs", () => {
  it("removes old unreferenced cache entries and keeps referenced or recent ones", async () => {
    const store = Store.init(root);
    await planned(store);
    const live = deriveState(store.events()).nodes.get("build")!.key!;
    const cache = join(store.dir, "cache");
    age(join(cache, `${live}.json`), 30);
    write(join(cache, "old.json"), "{}", 30);
    write(join(cache, "old.log"), "log", 30);
    write(join(cache, "orphanlog.log"), "log", 30);
    write(join(cache, "fresh.json"), "{}", 2);
    write(join(cache, `x.json.${"a".repeat(8)}.tmp`), "", 30);
    write(join(cache, `y.json.${"b".repeat(8)}.tmp`), "", 0);

    const preview = gcStore(store, { dryRun: true, now: NOW });
    expect(preview).toMatchObject({ dryRun: true, cacheRemoved: ["old", "orphanlog"], tmpFilesRemoved: [`cache/x.json.${"a".repeat(8)}.tmp`], worktreePruned: false });
    expect(existsSync(join(cache, "old.json"))).toBe(true);

    const r = gcStore(store, { now: NOW });
    expect(r.cacheRemoved).toEqual(["old", "orphanlog"]);
    expect(readdirSync(cache).sort()).toEqual([`${live}.json`, `${live}.log`, "fresh.json", `y.json.${"b".repeat(8)}.tmp`].sort());
    expect(store.cacheGet(live)).not.toBeNull();

    // days: 0이면 오늘 것도 (참조된 것은 여전히 남는다)
    expect(gcStore(store, { days: 0, now: NOW }).cacheRemoved).toEqual(["fresh"]);
    expect(existsSync(join(cache, `${live}.json`))).toBe(true);
  });

  it("keeps a cache entry that only a node's key.json still points to", async () => {
    const store = Store.init(root);
    await planned(store);
    write(join(store.dir, "cache", "prev.json"), "{}", 30);
    write(join(store.dir, "runs", "other", "key.json"), JSON.stringify({ key: "prev", material: {}, decision: "ran", reasons: [], at: "" }));
    expect(gcStore(store, { now: NOW }).cacheRemoved).toEqual([]);
  });

  it("rejects an invalid days value before touching anything", () => {
    const store = Store.init(root);
    expect(() => gcStore(store, { days: -1 })).toThrow(/non-negative/);
    expect(() => gcStore(store, { days: Number.NaN })).toThrow(/non-negative/);
    expect(() => gcStore(store, { days: Number.POSITIVE_INFINITY })).toThrow(/non-negative/);
  });

  it("removes folders of deleted nodes and files of earlier claims, keeping the live claim's", async () => {
    const store = Store.init(root);
    await planned(store);
    const task = claimNext(store, { only: "other" })!;
    const token = task.claim!;
    const runs = join(store.dir, "runs");
    write(join(runs, "gone", "log"));
    write(join(runs, "gone", "key.json"), "{}");
    for (const f of ["log", "prompt.md", "upstream.json", "result.json", `upstream-${token}.json`, `result-${token.slice(0, 12)}.json`, "upstream-0ldtoken.json", "result-0ldtoken1234.json"]) {
      write(join(runs, "other", f));
    }
    write(join(runs, "review", "upstream-stale.json"));
    write(join(runs, "review", "result-stale.json"));
    updateMember(store, "alice", { team: "t", roles: ["dev"], workspace: "shared" });
    write(join(runs, "_member-alice", "boot.md"));
    write(join(runs, "_member-bob", "boot.md"));

    const preview = gcStore(store, { dryRun: true, now: NOW });
    expect(existsSync(join(runs, "gone"))).toBe(true);
    const r = gcStore(store, { now: NOW });
    expect(r).toEqual({ ...preview, dryRun: false });
    expect(r.runDirsRemoved).toEqual(["_member-bob", "gone"]);
    expect(r.claimFilesRemoved).toEqual(["other/result-0ldtoken1234.json", "other/upstream-0ldtoken.json", "review/result-stale.json", "review/upstream-stale.json"]);
    expect(existsSync(join(runs, "gone"))).toBe(false);
    expect(existsSync(join(runs, "_member-alice", "boot.md"))).toBe(true);
    expect(readdirSync(join(runs, "other")).filter((f) => f !== "key.json").sort()).toEqual(
      ["log", "prompt.md", "upstream.json", "result.json", `upstream-${token}.json`, `result-${token.slice(0, 12)}.json`].sort(),
    );
    expect(readdirSync(join(runs, "review")).filter((f) => f !== "key.json")).toEqual([]);
    // 쥔 배정이 없으면 claim 파일은 모두 지난 것이다
    transition(store, { type: "revoke", ids: ["other"], reason: "test" });
    expect(gcStore(store, { now: NOW }).claimFilesRemoved).toEqual([`other/result-${token.slice(0, 12)}.json`, `other/upstream-${token}.json`]);
  });

  it("does nothing to git outside a repository, removes only temp git indexes, and leaves member tmp files and stale locks alone on dry-run", async () => {
    const store = Store.init(root);
    await planned(store);
    const idx = "index-1-12345678-1234-1234-1234-1234567890ab";
    write(join(store.dir, "tmp", idx));
    write(join(store.dir, "tmp", `${idx}.lock`));
    write(join(store.dir, "tmp", "handoff.md"), "member summary");
    const staleLock = join(store.dir, "graph.lock");
    mkdirSync(staleLock, { recursive: true });
    writeFileSync(join(staleLock, "owner.json"), JSON.stringify({ pid: 99999999, host: "other-dead-test" }));

    const preview = gcStore(store, { dryRun: true, now: NOW });
    expect(preview).toMatchObject({ tmpFilesRemoved: [`tmp/${idx}`, `tmp/${idx}.lock`], worktreePruned: false });
    expect(existsSync(staleLock)).toBe(true);
    expect(existsSync(join(store.dir, "tmp", idx))).toBe(true);
    expect(existsSync(join(store.dir, "tmp", "handoff.md"))).toBe(true);

    rmSync(staleLock, { recursive: true, force: true });
    const r = gcStore(store, { now: NOW });
    expect(r).toMatchObject({ tmpFilesRemoved: [`tmp/${idx}`, `tmp/${idx}.lock`], cleanRefsRemoved: [], planRefsRemoved: [], keptRefs: [], keptRefsRemoved: [], worktreePruned: false });
    expect(existsSync(join(store.dir, "tmp", idx))).toBe(false);
    expect(existsSync(join(store.dir, "tmp", `${idx}.lock`))).toBe(false);
    expect(existsSync(join(store.dir, "tmp", "handoff.md"))).toBe(true);
    expect(gcStore(store, { now: NOW })).toMatchObject({ cacheRemoved: [], runDirsRemoved: [], claimFilesRemoved: [], tmpFilesRemoved: [] });
  });

  it("revalidates cached entries under graph.lock and runs the node fresh if gc removed a hit mid-tick", async () => {
    const store = Store.init(root);
    writeFileSync(join(root, "in.txt"), "A");
    const one: GraphSpec = { version: 1, nodes: { a: { run: "echo ran-fresh", inputs: ["in.txt"] } } };
    await planned(store, one);
    writeFileSync(join(root, "in.txt"), "B");
    store.append({ type: "reset" });
    await runWorker(store, { pollMs: 20 });
    writeFileSync(join(root, "in.txt"), "A");
    store.append({ type: "reset" });

    const orig = store.cacheGet.bind(store);
    let evicted = false;
    vi.spyOn(store, "cacheGet").mockImplementation((key) => {
      const hit = orig(key);
      if (hit && !evicted) {
        evicted = true;
        gcStore(store, { days: 0, now: Date.now() });
      }
      return hit;
    });

    await runWorker(store, { pollMs: 20 });
    const ns = deriveState(store.events()).nodes.get("a")!;
    expect(ns.status).toBe("succeeded");
    expect(ns.summary).toContain("ran-fresh");
  });

  it("treats missing or concurrently evicted cache files as a clean miss in Store.cacheGet", async () => {
    const store = Store.init(root);
    writeFileSync(join(root, "in.txt"), "A");
    await planned(store, { version: 1, nodes: { a: { run: "echo ok", inputs: ["in.txt"] } } });
    const key = deriveState(store.events()).nodes.get("a")!.key!;
    expect(store.cacheGet("does-not-exist")).toBeNull();
    rmSync(join(store.dir, "cache", `${key}.json`));
    expect(store.cacheGet(key)).toBeNull();
  });

  it("rejects non-single-segment graph names and allows single-segment names including spaces", () => {
    for (const ok of ["side", "review team", "feature-ui", "v1.2_beta"]) {
      expect(assertValidGraphName(ok)).toBe(ok);
    }
    expect(() => assertValidGraphName("")).toThrow(InvalidGraphNameError);
    expect(() => assertValidGraphName("bad\0name")).toThrow(InvalidGraphNameError);
    expect(() => Store.has(root, "bad\0name")).toThrow(InvalidGraphNameError);
    expect(() => new Store(root, "bad\0name")).toThrow(InvalidGraphNameError);
    for (const bad of ["feature/ui", "feature/runs", "../escape", "a\\b", ".", "..", "   ", "line\nname", "nel\u0085name"]) {
      expect(() => assertValidGraphName(bad)).toThrow(InvalidGraphNameError);
      expect(() => Store.has(root, bad)).toThrow(InvalidGraphNameError);
      expect(() => new Store(root, bad)).toThrow(InvalidGraphNameError);
      vi.stubEnv("MSHR_GRAPH", bad);
      expect(() => graphName()).toThrow(InvalidGraphNameError);
      vi.unstubAllEnvs();
    }
    expect(Store.has(root, "main")).toBe(false);
    expect(new Store(root, "").graph).toBeUndefined();
  });

  it("aborts gc and keeps cache when a referenced node's key.json is unreadable or corrupted", async () => {
    const store = Store.init(root);
    await planned(store);
    const cacheFile = join(store.dir, "cache", "prev.json");
    const keyFile = join(store.dir, "runs", "other", "key.json");
    write(cacheFile, "{}", 30);
    write(keyFile, JSON.stringify({ key: "prev", material: {}, decision: "ran", reasons: [], at: "" }));

    if (process.getuid?.() !== 0) {
      chmodSync(keyFile, 0o000);
      try {
        expect(() => gcStore(store, { days: 0, now: NOW })).toThrow(/could not read/);
        expect(existsSync(cacheFile)).toBe(true);
      } finally {
        chmodSync(keyFile, 0o644);
      }
    }

    write(keyFile, "{");
    expect(() => gcStore(store, { days: 0, now: NOW })).toThrow(/corrupted/);
    expect(existsSync(cacheFile)).toBe(true);

    for (const bad of [{ key: null }, { key: "" }, {}]) {
      write(keyFile, JSON.stringify(bad));
      expect(() => gcStore(store, { days: 0, now: NOW })).toThrow(/corrupted/);
      expect(existsSync(cacheFile)).toBe(true);
    }
  });

  it("aborts gc before removing local files when ownership files are corrupted outside a Git repository", async () => {
    const store = Store.init(root);
    await planned(store);
    write(join(store.dir, "runs", "gone", "log"));
    writeFileSync(join(store.dir, "kept-worktrees.json"), "[{");
    expect(() => gcStore(store, { now: NOW })).toThrow(/corrupted/);
    expect(existsSync(join(store.dir, "runs", "gone", "log"))).toBe(true);
  });
});

describe("gcStore: git refs", () => {
  let head: string;
  beforeEach(() => {
    git("init", "-q");
    writeFileSync(join(root, ".gitignore"), ".mshr\n");
    writeFileSync(join(root, "a.txt"), "one\n");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    head = git("rev-parse", "HEAD");
  });
  const ref = (name: string) => git("update-ref", name, head);

  it("keeps refs owned by worktrees, members, kept worktrees and staged claims in every graph; prunes the rest", async () => {
    const store = Store.init(root);
    await planned(store);
    const side = namedStore("side");
    await planned(side);
    const cleanP = cleanRefPrefix(store.root);
    const planP = planRefPrefix(store.root);
    const keptP = keptRefPrefix(store.root);

    // 살아 있는 worktree
    const wt = join(outside, "runs", "build", "attempt-live");
    mkdirSync(join(wt, ".."), { recursive: true });
    git("worktree", "add", "--detach", wt, head);
    ref(`${cleanP}/attempt-live`);
    // 등록된 멤버 (기본 그래프와 이름 있는 그래프)
    const alice = updateMember(store, "alice", { team: "t", roles: ["dev"], workspace: "worktree" });
    const carol = updateMember(side, "carol", { team: "t", roles: ["dev"], workspace: "worktree" });
    ref(`${cleanP}/${alice.session}`);
    ref(`${cleanP}/${carol.session}`);
    // 보존에 실패해 남긴 worktree (이름 있는 그래프)
    writeFileSync(join(side.dir, "kept-worktrees.json"), JSON.stringify([{ owner: "run x", path: join(outside, "gone", "attempt-kept"), error: "index.lock" }]));
    ref(`${cleanP}/attempt-kept`);
    // 주인 없는 clean ref
    ref(`${cleanP}/dead-session`);

    // 반영이 확인되지 않은 계획 (양쪽 그래프)
    const staged = (s: Store, id: string) => {
      const token = claimNext(s, { only: id })!.claim!;
      const plan = { paths: ["a.txt"], before: head, after: head, ref: `${planP}/${token}/${head}` };
      transition(s, { type: "stage", id, token, to: head, plan });
      ref(`${plan.ref}/before`);
      ref(`${plan.ref}/after`);
      return plan.ref;
    };
    const mine = staged(store, "other");
    const theirs = staged(side, "other");
    // 끝난 계획과 헤드리스 실행이 남긴 계획
    ref(`${planP}/finished-token/abc/before`);
    ref(`${planP}/run/1234/after`);
    // 반영되지 않은 작업
    ref(`${keptP}/dead-session/${head}`);

    const preview = gcStore(store, { dryRun: true, now: NOW });
    expect(preview).toMatchObject({
      cleanRefsRemoved: [`${cleanP}/dead-session`],
      planRefsRemoved: [`${planP}/finished-token/abc/before`, `${planP}/run/1234/after`],
      keptRefs: [`${keptP}/dead-session/${head}`],
      keptRefsRemoved: [],
      worktreePruned: false,
    });
    expect(refs(cleanP)).toContain(`${cleanP}/dead-session`);

    const r = gcStore(store, { now: NOW });
    expect(r).toEqual({ ...preview, dryRun: false, worktreePruned: true });
    expect(refs()).toEqual(
      [
        `${cleanP}/${alice.session}`,
        `${cleanP}/${carol.session}`,
        `${cleanP}/attempt-kept`,
        `${cleanP}/attempt-live`,
        `${keptP}/dead-session/${head}`,
        `${mine}/after`,
        `${mine}/before`,
        `${theirs}/after`,
        `${theirs}/before`,
      ].sort(),
    );

    // MSHR_GRAPH가 이름 있는 그래프로 잡혀 있어도 기본 그래프의 살아 있는 ref를 지우지 않는다
    vi.stubEnv("MSHR_GRAPH", "side");
    expect(gcStore(side, { now: NOW })).toMatchObject({ cleanRefsRemoved: [], planRefsRemoved: [] });

    // 대소문자 구분 없는 파일 시스템에서는 -g SIDE처럼 다른 대소문자로 열어도 중복 없이 side 그래프를 보존한다
    if (existsSync(join(physical(root), ".mshr", "graphs", "SIDE"))) {
      const upperSide = new Store(physical(root), "SIDE");
      expect(gcStore(upperSide, { now: NOW })).toMatchObject({ cleanRefsRemoved: [], planRefsRemoved: [] });
    }
  });

  it("discovers symlinked named graphs such as .mshr/graphs/side -> external dir and keeps their active refs", async () => {
    const store = Store.init(root);
    await planned(store);
    const extRoot = join(outside, "external-side-project");
    mkdirSync(extRoot, { recursive: true });
    const extStore = Store.init(extRoot);
    await planned(extStore);

    mkdirSync(join(store.root, ".mshr", "graphs"), { recursive: true });
    symlinkSync(extStore.dir, join(store.root, ".mshr", "graphs", "side"));

    const symSide = new Store(store.root, "side");
    const planP = planRefPrefix(store.root);
    const tok = claimNext(symSide, { only: "other" })!.claim!;
    const planRef = `${planP}/${tok}/${head}`;
    transition(symSide, { type: "stage", id: "other", token: tok, to: head, plan: { paths: ["a.txt"], before: head, after: head, ref: planRef } });
    ref(`${planRef}/before`);
    ref(`${planRef}/after`);

    expect(Store.has(store.root, "side")).toBe(true);
    expect(gcStore(store, { now: NOW })).toMatchObject({ cleanRefsRemoved: [], planRefsRemoved: [] });
    expect(refs()).toEqual([`${planRef}/after`, `${planRef}/before`].sort());
  });

  it("never deletes refs owned by another msh project sharing the same Git repo or legacy unscoped refs", async () => {
    const store = Store.init(root);
    await planned(store);
    const nestedDir = join(root, "packages", "sub");
    mkdirSync(nestedDir, { recursive: true });
    const nested = Store.init(nestedDir);
    await planned(nested);

    const outerPlan = `${planRefPrefix(store.root)}/outer-token/${head}`;
    ref(`${outerPlan}/before`);
    ref(`${outerPlan}/after`);
    ref(`${cleanRefPrefix(store.root)}/outer-session`);
    ref(`${keptRefPrefix(store.root)}/outer-wt/${head}`);
    ref("refs/mshr/plans/legacy-token/abc/before");
    ref("refs/mshr/clean/legacy-session");

    expect(gcStore(nested, { kept: true, now: NOW })).toMatchObject({
      cleanRefsRemoved: [],
      planRefsRemoved: [],
      keptRefs: [],
      keptRefsRemoved: [],
    });
    expect(refs()).toEqual(
      [
        `${cleanRefPrefix(store.root)}/outer-session`,
        "refs/mshr/clean/legacy-session",
        `${keptRefPrefix(store.root)}/outer-wt/${head}`,
        `${outerPlan}/after`,
        `${outerPlan}/before`,
        "refs/mshr/plans/legacy-token/abc/before",
      ].sort(),
    );
  });

  it("drops a worktree's clean ref once the worktree is gone and prunes its record", async () => {
    const store = Store.init(root);
    await planned(store);
    const cleanP = cleanRefPrefix(store.root);
    const wt = join(outside, "attempt-x");
    git("worktree", "add", "--detach", wt, head);
    ref(`${cleanP}/attempt-x`);
    expect(gcStore(store, { now: NOW }).cleanRefsRemoved).toEqual([]);
    rmSync(wt, { recursive: true, force: true });
    // 기록이 남은 동안 git worktree list에는 아직 나온다: 첫 gc가 prune하고, 다음 gc가 ref를 지운다
    gcStore(store, { now: NOW });
    expect(git("worktree", "list", "--porcelain")).not.toContain("attempt-x");
    expect(gcStore(store, { now: NOW }).cleanRefsRemoved).toEqual([`${cleanP}/attempt-x`]);
  });

  it("removes refs/mshr/kept only with kept: true", async () => {
    const store = Store.init(root);
    await planned(store);
    const keptP = keptRefPrefix(store.root);
    ref(`${keptP}/s1/${head}`);
    ref(`${keptP}/s2/${head}`);
    const all = [`${keptP}/s1/${head}`, `${keptP}/s2/${head}`];

    expect(gcStore(store, { now: NOW })).toMatchObject({ keptRefs: all, keptRefsRemoved: [] });
    expect(refs(keptP)).toEqual(all);

    expect(gcStore(store, { kept: true, dryRun: true, now: NOW })).toMatchObject({ keptRefs: all, keptRefsRemoved: all });
    expect(refs(keptP)).toEqual(all);

    expect(gcStore(store, { kept: true, now: NOW })).toMatchObject({ keptRefs: all, keptRefsRemoved: all });
    expect(refs(keptP)).toEqual([]);
  });

  it("deletes nothing when a graph's state or corrupted ownership records cannot be read", async () => {
    const store = Store.init(root);
    await planned(store);
    const side = namedStore("side");
    await planned(side);
    const cleanP = cleanRefPrefix(store.root);
    ref(`${cleanP}/dead-session`);
    write(join(store.dir, "runs", "gone", "log"));
    write(join(store.dir, "runs", "_member-alice", "boot.md"));

    // truncated members.json
    writeFileSync(join(store.dir, "members.json"), '{"alice":{"session":');
    expect(() => gcStore(store, { now: NOW })).toThrow(/corrupted/);
    expect(refs(cleanP)).toEqual([`${cleanP}/dead-session`]);
    expect(existsSync(join(store.dir, "runs", "gone"))).toBe(true);
    expect(existsSync(join(store.dir, "runs", "_member-alice", "boot.md"))).toBe(true);

    // truncated kept-worktrees.json
    rmSync(join(store.dir, "members.json"));
    writeFileSync(join(side.dir, "kept-worktrees.json"), "[{");
    expect(() => gcStore(store, { now: NOW })).toThrow(/corrupted/);
    expect(refs(cleanP)).toEqual([`${cleanP}/dead-session`]);
    expect(existsSync(join(store.dir, "runs", "gone"))).toBe(true);

    // older msh format in sibling graph
    rmSync(join(side.dir, "kept-worktrees.json"));
    writeFileSync(join(side.dir, "members.json"), JSON.stringify({ old: { team: "t", roles: [] } }));
    expect(() => gcStore(store, { now: NOW })).toThrow(/older msh/);
    expect(refs(cleanP)).toEqual([`${cleanP}/dead-session`]);
    expect(existsSync(join(store.dir, "runs", "gone"))).toBe(true);

    // unreadable sibling graph directory or .mshr/graphs root aborts before deleting anything
    rmSync(join(side.dir, "members.json"));
    if (process.getuid?.() !== 0) {
      for (const [target, mode] of [[side.dir, 0o000], [side.dir, 0o444], [join(store.root, ".mshr", "graphs"), 0o000]] as const) {
        chmodSync(target, mode);
        try {
          expect(() => gcStore(store, { now: NOW })).toThrow(/EACCES|permission/i);
          expect(refs(cleanP)).toEqual([`${cleanP}/dead-session`]);
          expect(existsSync(join(store.dir, "runs", "gone"))).toBe(true);
        } finally {
          chmodSync(target, 0o755);
        }
      }
    }
  });
});
