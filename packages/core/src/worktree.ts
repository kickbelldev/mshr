import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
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

export interface ApplyResult {
  ok: boolean;
  files: string[];
  commit: string;
  error?: string;
}

/** worktree의 지금 변경을 커밋한다 (변경이 없으면 HEAD 그대로). 그 커밋. */
export function commitWorkspace(path: string, message: string, share: string[]): string {
  git(path, ["add", "-A", "--", ".", ...excludes(path, share)]);
  if (git(path, ["status", "--porcelain", "--untracked-files=no"]) !== "") {
    git(path, ["commit", "--quiet", "--no-verify", "-m", message], IDENT);
  }
  return git(path, ["rev-parse", "HEAD"]);
}

/** from..to 사이에 바뀐 파일. */
export function changedBetween(path: string, from: string, to: string): string[] {
  return git(path, ["diff", "--name-only", from, to]).split("\n").filter(Boolean);
}

/**
 * from..to 변경이 본 트리 작업 디렉터리에 들어가 있게 한다 (전부 아니면 전무). 몇 번 불러도 결과가 같다:
 * 이미 들어가 있으면(거꾸로 빼낼 수 있으면) 아무것도 하지 않는다.
 */
export function ensureApplied(store: Store, path: string, from: string, to: string): ApplyResult {
  const files = changedBetween(path, from, to);
  if (files.length === 0) return { ok: true, files, commit: to };
  const patch = execFileSync("git", ["diff", "--binary", from, to], { cwd: path, maxBuffer: 256 * 1024 * 1024 });
  const apply = (args: string[]) => execFileSync("git", ["apply", "--whitespace=nowarn", ...args, "-"], { cwd: store.root, input: patch, stdio: ["pipe", "pipe", "pipe"] });
  try {
    apply(["--check", "--reverse"]);
    return { ok: true, files, commit: to }; // 이미 반영됨 (지난 시도가 반영 뒤에 멈췄다)
  } catch {
    // 아직 반영되지 않음
  }
  try {
    apply([]);
    return { ok: true, files, commit: to };
  } catch (e) {
    const err = (e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e);
    return { ok: false, files, commit: to, error: err.split("\n").slice(0, 6).join("\n") };
  }
}

/** 헤드리스 실행: worktree의 변경을 커밋하고, base 이후 변경만 본 트리 작업 디렉터리에 적용한다 (전부 아니면 전무). */
export function applyWorktree(store: Store, path: string, base: string, message: string, share: string[]): ApplyResult {
  return ensureApplied(store, path, base, commitWorkspace(path, message, share));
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
