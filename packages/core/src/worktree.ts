import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { sha256 } from "./hash.js";
import type { Store } from "./store.js";

// 멤버별 작업 공간 (git worktree).
// 멤버는 자기 worktree에서 일하고, 다른 멤버의 반쯤 된 수정을 보지 않는다.
// 작업을 받을 때 본 트리의 현재 내용(커밋 안 된 것 포함)으로 맞추고,
// msh done 때 자기 변경만 본 트리 작업 디렉터리에 적용한다. 사용자의 HEAD, 인덱스, 브랜치는 건드리지 않는다.

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv, input?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  }).trim();
}

const IDENT = { GIT_AUTHOR_NAME: "mshr", GIT_AUTHOR_EMAIL: "mshr@localhost", GIT_COMMITTER_NAME: "mshr", GIT_COMMITTER_EMAIL: "mshr@localhost" };

/** 함께 쓰는 경로 중 .gitignore로 이미 빠지지 않는 것만 pathspec으로 뺀다 (무시된 경로를 적으면 git add가 실패한다). */
function excludes(cwd: string, share: string[]): string[] {
  return share
    .filter((p) => {
      try {
        git(cwd, ["check-ignore", "-q", p]);
        return false;
      } catch {
        return true;
      }
    })
    .map((p) => `:(exclude)${p}`);
}

export function isGitRepo(root: string): boolean {
  try {
    return git(root, ["rev-parse", "--is-inside-work-tree"]) === "true";
  } catch {
    return false;
  }
}

/** 멤버 worktree 위치: 프로젝트 밖(캐시 폴더)에 둔다. 안에 두면 테스트 도구의 ** 검색에 잡힌다. */
export function worktreePath(root: string, member: string): string {
  const base = process.env.MSHR_WORKTREES ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "mshr", "worktrees");
  return join(base, `${basename(root)}-${sha256(root).slice(0, 8)}`, member);
}

/**
 * 본 트리 작업 디렉터리의 지금 내용을 커밋 객체로 만든다 (임시 인덱스 사용, .gitignore와 .mshr 제외).
 * 사용자의 인덱스와 HEAD는 그대로다.
 */
export function snapshotCommit(store: Store): string {
  const root = store.root;
  const index = join(store.dir, "tmp", `index-${process.pid}-${Date.now()}`);
  mkdirSync(dirname(index), { recursive: true });
  const env = { GIT_INDEX_FILE: index };
  try {
    let head: string | null = null;
    try {
      head = git(root, ["rev-parse", "--verify", "HEAD"]);
      git(root, ["read-tree", head], env);
    } catch {
      head = null;
    }
    git(root, ["add", "-A", "--", ".", ...excludes(root, [".mshr"])], env);
    const tree = git(root, ["write-tree"], env);
    return git(root, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "mshr snapshot"], IDENT);
  } finally {
    rmSync(index, { force: true });
  }
}

/** 멤버 worktree를 만든다 (detached, 브랜치를 만들지 않는다). share 경로(node_modules 등)는 본 트리로 링크한다. */
export function ensureWorktree(store: Store, member: string, share: string[]): string {
  const path = worktreePath(store.root, member);
  if (!existsSync(join(path, ".git"))) {
    rmSync(path, { recursive: true, force: true });
    mkdirSync(dirname(path), { recursive: true });
    git(store.root, ["worktree", "add", "--detach", path, snapshotCommit(store)]);
  }
  for (const rel of share) {
    const src = join(store.root, rel);
    const dst = join(path, rel);
    if (existsSync(src) && !existsSync(dst)) {
      mkdirSync(dirname(dst), { recursive: true });
      symlinkSync(src, dst);
    }
  }
  return path;
}

export interface SyncResult {
  base: string;
  /** 지난 작업에서 적용되지 않은 수정이 남아 있었다면, 버리기 전에 남겨 둔 커밋. */
  leftover?: string;
}

/** 작업을 시작하기 전: worktree를 본 트리의 지금 내용으로 맞춘다. 돌아오는 base가 done 때 diff의 기준이다. */
export function syncWorktree(store: Store, path: string, share: string[]): SyncResult {
  const snap = snapshotCommit(store);
  const excl = excludes(path, share);
  let leftover: string | undefined;
  if (git(path, ["status", "--porcelain", "--", ".", ...excl]) !== "") {
    // 실패했거나 풀린 작업의 흔적: 커밋으로 남기고(복구용) 버린다.
    git(path, ["add", "-A", "--", ".", ...excl]);
    git(path, ["commit", "--quiet", "--no-verify", "-m", "mshr: unapplied changes"], IDENT);
    leftover = git(path, ["rev-parse", "HEAD"]);
  }
  git(path, ["checkout", "--quiet", "--force", "--detach", snap]);
  return { base: snap, ...(leftover ? { leftover } : {}) };
}

/** worktree의 지금 변경을 커밋한다 (변경이 없으면 HEAD 그대로). 그 커밋. */
export function commitWorkspace(path: string, message: string, share: string[]): string {
  git(path, ["add", "-A", "--", ".", ...excludes(path, share)]);
  if (git(path, ["status", "--porcelain", "--untracked-files=no"]) !== "") {
    git(path, ["commit", "--quiet", "--no-verify", "-m", message], IDENT);
  }
  return git(path, ["rev-parse", "HEAD"]);
}

/** from..to 사이에 바뀐 파일 (git이 이스케이프하지 않은 원래 경로, 이름 바꾸기는 지우기와 만들기로). */
export function changedBetween(path: string, from: string, to: string): string[] {
  return gitRaw(path, ["diff", "--name-only", "-z", "--no-renames", from, to]).toString("utf8").split("\0").filter(Boolean);
}

// ---------------------------------------------------------------------------
// 본 트리에 반영하기: 계획(plan)과 설치(install).
//
// 계획은 본 트리를 건드리지 않고, from..to 패치를 "지금 본 트리"에 적용했을 때 바뀌는 파일마다
// 적용 전(before)과 적용 후(after)의 git 객체(모드와 내용 해시)를 계산한다. 결과 내용은 git 객체로 저장된다.
// 설치는 파일마다 본 트리가 after면 건너뛰고, before면 after로 바꾸고, 둘 다 아니면 아무것도 쓰지 않고 충돌로 알린다.
//
// 그래서 설치는 몇 번을 다시 해도 같다. 중간에 멈춘 반영을 잇는 일은 "기록한 계획을 다시 설치"뿐이고,
// 처음 반영과 복구를 다르게 판정할 필요가 없다. 비교는 모드(실행 비트, 심볼릭 링크)까지 포함한다.
// ---------------------------------------------------------------------------

/** git 객체 하나: 모드(100644, 100755, 120000)와 blob 해시. null이면 파일이 없다. */
export type FileEntry = { mode: string; sha: string } | null;
export type ApplyPlan = Record<string, { before: FileEntry; after: FileEntry }>;

export type PlanResult = { ok: true; plan: ApplyPlan; files: string[] } | { ok: false; files: string[]; error: string };

function gitRaw(cwd: string, args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer): Buffer {
  return execFileSync("git", args, { cwd, env: { ...process.env, ...env }, input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

const sameEntry = (a: FileEntry, b: FileEntry) => (a === null || b === null ? a === b : a.mode === b.mode && a.sha === b.sha);

/** 본 트리 파일 f의 지금 상태를 git 객체로 (내용은 객체 저장소에 쓴다). 디렉터리 등 파일이 아닌 것은 비교에서 늘 다르게. */
function mainEntry(store: Store, f: string): FileEntry {
  const abs = join(store.root, f);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return { mode: "120000", sha: gitRaw(store.root, ["hash-object", "-w", "--stdin"], undefined, readlinkSync(abs)).toString().trim() };
  if (!st.isFile()) return { mode: "dir", sha: "" };
  const sha = gitRaw(store.root, ["hash-object", "-w", "--no-filters", "--", abs]).toString().trim();
  return { mode: st.mode & 0o100 ? "100755" : "100644", sha };
}

/** from..to(작업 공간의 커밋)를 지금 본 트리에 적용한 결과를 계산한다. 본 트리는 건드리지 않는다. 패치가 맞지 않으면 충돌. */
export function planApply(store: Store, path: string, from: string, to: string): PlanResult {
  const files = changedBetween(path, from, to);
  if (files.length === 0) return { ok: true, plan: {}, files };
  const before = Object.fromEntries(files.map((f) => [f, mainEntry(store, f)]));
  const index = join(store.dir, "tmp", `apply-${process.pid}-${Date.now()}`);
  mkdirSync(dirname(index), { recursive: true });
  const env = { GIT_INDEX_FILE: index };
  try {
    // 임시 인덱스에 바뀔 파일들의 지금 본 트리 상태만 넣고, 패치를 그 인덱스에 적용한다.
    gitRaw(store.root, ["read-tree", "--empty"], env);
    const info = files.flatMap((f) => (before[f] && before[f]!.mode !== "dir" ? [`${before[f]!.mode} ${before[f]!.sha}\t${f}\0`] : [])).join("");
    if (info) gitRaw(store.root, ["update-index", "-z", "--index-info"], env, info);
    const conflicting = files.filter((f) => before[f]?.mode === "dir");
    if (conflicting.length > 0) return { ok: false, files, error: `not a file in the main tree: ${conflicting.join(", ")}` };
    const patch = gitRaw(path, ["diff", "--binary", "--full-index", "--no-renames", from, to]);
    try {
      gitRaw(store.root, ["apply", "--cached", "--whitespace=nowarn", "-"], env, patch);
    } catch (e) {
      const err = (e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e);
      return { ok: false, files, error: err.split("\n").slice(0, 6).join("\n") };
    }
    const after = new Map<string, FileEntry>();
    for (const rec of gitRaw(store.root, ["ls-files", "-s", "-z"], env).toString("utf8").split("\0").filter(Boolean)) {
      const [meta, f] = [rec.slice(0, rec.indexOf("\t")), rec.slice(rec.indexOf("\t") + 1)];
      const [mode, sha] = meta.split(" ");
      after.set(f, { mode: mode!, sha: sha! });
    }
    return { ok: true, files, plan: Object.fromEntries(files.map((f) => [f, { before: before[f]!, after: after.get(f) ?? null }])) };
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * 계획을 본 트리에 설치한다. 파일마다: 이미 after면 그대로, before면 after로, 그 밖이면 충돌.
 * 충돌이 하나라도 있으면 아무것도 쓰지 않는다. 몇 번을 다시 불러도 결과가 같다.
 */
export function installPlan(store: Store, plan: ApplyPlan): { ok: true } | { ok: false; error: string } {
  const todo: [string, FileEntry][] = [];
  const conflicts: string[] = [];
  for (const [f, { before, after }] of Object.entries(plan)) {
    const now = mainEntry(store, f);
    if (sameEntry(now, after)) continue;
    if (sameEntry(now, before)) todo.push([f, after]);
    else conflicts.push(f);
  }
  if (conflicts.length > 0) return { ok: false, error: `changed in the main tree meanwhile: ${conflicts.join(", ")}` };
  for (const [f, want] of todo) {
    const abs = join(store.root, f);
    if (want === null) {
      rmSync(abs, { force: true });
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    const blob = gitRaw(store.root, ["cat-file", "blob", want.sha]);
    const tmp = `${abs}.mshr-${process.pid}.tmp`;
    if (want.mode === "120000") symlinkSync(blob.toString(), tmp);
    else {
      writeFileSync(tmp, blob);
      chmodSync(tmp, want.mode === "100755" ? 0o755 : 0o644);
    }
    renameSync(tmp, abs);
  }
  return { ok: true };
}

/** 헤드리스 실행: worktree의 변경을 커밋하고, base 이후 변경만 본 트리에 반영한다 (충돌이면 아무것도 쓰지 않는다). 그래프 잠금 안에서 부른다. */
export function applyWorktree(store: Store, path: string, base: string, message: string, share: string[]): { ok: boolean; files: string[]; commit: string; error?: string } {
  const commit = commitWorkspace(path, message, share);
  const p = planApply(store, path, base, commit);
  if (!p.ok) return { ok: false, files: p.files, commit, error: p.error };
  const r = installPlan(store, p.plan);
  return r.ok ? { ok: true, files: p.files, commit } : { ok: false, files: p.files, commit, error: r.error };
}

export function removeWorktree(store: Store, member: string): void {
  const path = worktreePath(store.root, member);
  if (!existsSync(path)) return;
  try {
    git(store.root, ["worktree", "remove", "--force", path]);
  } catch {
    rmSync(path, { recursive: true, force: true });
    try {
      git(store.root, ["worktree", "prune"]);
    } catch {
      // 무시
    }
  }
}
