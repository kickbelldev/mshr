import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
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
/** 이름 있는 그래프는 자기 worktree를 따로 쓴다 (같은 멤버 이름, 같은 노드 id라도 겹치지 않게). */
const slot = (store: Store, member: string) => (store.graph ? `${store.graph}--${member}` : member);

export function ensureWorktree(store: Store, member: string, share: string[]): string {
  const path = worktreePath(store.root, slot(store, member));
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
  // 다른 그래프가 본 트리에 쓰는 도중의 모습을 찍지 않게 본 트리 잠금 안에서.
  const snap = store.withTreeLock(() => snapshotCommit(store));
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
// 본 트리에 반영하기: 계획(plan)과 설치(install). 파일을 쓰는 일은 Git이 한다.
//
// 바뀌는 경로만 담은 임시 인덱스로 본 트리의 지금 상태를 트리 객체로 만든다(before). 거기에 패치를
// git apply --cached로 얹은 트리가 after다. 둘 다 Git 객체라 stage 기록에 해시만 남긴다.
// 설치는 다시 지금 상태를 트리로 만들고(cur), 경로마다 cur가 before나 after인지 확인한 뒤
// git read-tree -m -u cur after로 작업 디렉터리를 바꾼다. 줄 끝 변환(.gitattributes), 심볼릭 링크와
// 상위 경로 안전성, 디렉터리와 파일 교체, 추적하지 않는 파일 보호는 Git의 체크아웃이 맡는다.
//
// 설치는 몇 번을 다시 해도 같다: cur가 이미 after면 할 일이 없고, 일부만 들어갔으면 나머지만 바뀐다.
// 경로마다 before도 after도 아닌 파일이 있으면(그 사이 누가 고쳤다) 아무것도 쓰지 않고 충돌로 알린다.
// 계획과 설치는 본 트리 잠금(저장소에 하나) 안에서 한다.
// ---------------------------------------------------------------------------

/** 반영 계획: 바뀌는 경로와, 지금 본 트리에 패치를 얹기 전후의 트리 객체. */
export interface ApplyPlan {
  paths: string[];
  before: string;
  after: string;
}

export type PlanResult = { ok: true; plan: ApplyPlan; files: string[] } | { ok: false; files: string[]; error: string };

function gitRaw(cwd: string, args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer): Buffer {
  return execFileSync("git", args, { cwd, env: { ...process.env, ...env }, input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

const gitError = (e: unknown) => ((e as { stderr?: Buffer }).stderr?.toString().trim() || String(e)).split("\n").slice(0, 6).join("\n");

/** 임시 인덱스 하나를 쓰고 지운다 (사용자의 인덱스는 건드리지 않는다). */
function withTempIndex<T>(store: Store, fn: (env: NodeJS.ProcessEnv) => T): T {
  const index = join(store.dir, "tmp", `index-${process.pid}-${randomUUID()}`);
  mkdirSync(dirname(index), { recursive: true });
  try {
    return fn({ GIT_INDEX_FILE: index });
  } finally {
    rmSync(index, { force: true });
  }
}

/** 임시 인덱스에 본 트리에 있는 그 경로들의 지금 상태를 넣는다 (Git의 정규화 규칙 그대로). 디렉터리인 경로는 없는 것으로. */
function loadMain(store: Store, env: NodeJS.ProcessEnv, paths: string[]): void {
  gitRaw(store.root, ["read-tree", "--empty"], env);
  const files = paths.filter((p) => {
    try {
      return !lstatSync(join(store.root, p)).isDirectory();
    } catch {
      return true; // 없는 파일: --remove가 인덱스에서 뺀다
    }
  });
  if (files.length > 0) gitRaw(store.root, ["update-index", "--add", "--remove", "-z", "--stdin"], env, files.join("\0") + "\0");
}

/** 트리의 경로별 "모드 해시". */
function entries(store: Store, tree: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rec of gitRaw(store.root, ["ls-tree", "-r", "-z", tree]).toString("utf8").split("\0").filter(Boolean)) {
    const tab = rec.indexOf("\t");
    const [mode, , sha] = rec.slice(0, tab).split(" ");
    out.set(rec.slice(tab + 1), `${mode} ${sha}`);
  }
  return out;
}

/** from..to(작업 공간의 커밋)를 지금 본 트리에 얹은 결과를 계산한다. 본 트리는 건드리지 않는다. 패치가 맞지 않으면 충돌. */
export function planApply(store: Store, path: string, from: string, to: string): PlanResult {
  const files = changedBetween(path, from, to);
  return store.withTreeLock(() =>
    withTempIndex(store, (env): PlanResult => {
      try {
        loadMain(store, env, files);
        const before = gitRaw(store.root, ["write-tree"], env).toString().trim();
        const patch = gitRaw(path, ["diff", "--binary", "--full-index", "--no-renames", from, to]);
        if (patch.length > 0) gitRaw(store.root, ["apply", "--cached", "--whitespace=nowarn", "-"], env, patch);
        const after = gitRaw(store.root, ["write-tree"], env).toString().trim();
        return { ok: true, files, plan: { paths: files, before, after } };
      } catch (e) {
        return { ok: false, files, error: gitError(e) };
      }
    }),
  );
}

/**
 * 계획을 본 트리에 설치한다. 이미 들어간 경로는 그대로 두고 나머지만 바꾼다. 경로마다 지금 상태가 계획의 전도 후도 아니면
 * 아무것도 쓰지 않고 충돌. 기존 파일의 접근 권한은 유지한다 (실행 비트만 계획대로). 몇 번을 다시 불러도 결과가 같다.
 */
export function installPlan(store: Store, plan: ApplyPlan): { ok: true } | { ok: false; error: string } {
  if (plan.paths.length === 0) return { ok: true };
  return store.withTreeLock(() =>
    withTempIndex(store, (env): { ok: true } | { ok: false; error: string } => {
      try {
        loadMain(store, env, plan.paths);
        const cur = gitRaw(store.root, ["write-tree"], env).toString().trim();
        if (cur === plan.after) return { ok: true };
        const [now, before, after] = [entries(store, cur), entries(store, plan.before), entries(store, plan.after)];
        const moved = plan.paths.filter((p) => now.get(p) !== before.get(p) && now.get(p) !== after.get(p));
        if (moved.length > 0) return { ok: false, error: `changed in the main tree meanwhile: ${moved.join(", ")}` };
        const perms = new Map<string, number>();
        for (const p of plan.paths) {
          try {
            const st = lstatSync(join(store.root, p));
            if (st.isFile()) perms.set(p, st.mode & 0o7777);
          } catch {
            // 새 파일: Git이 umask대로 만든다
          }
        }
        gitRaw(store.root, ["read-tree", "-m", "-u", cur, plan.after], env);
        for (const [p, old] of perms) {
          const want = after.get(p);
          if (!want) continue;
          const exec = want.startsWith("100755");
          try {
            if (lstatSync(join(store.root, p)).isFile()) chmodSync(join(store.root, p), exec ? old | ((old & 0o444) >> 2) : old & ~0o111);
          } catch {
            // 무시
          }
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: gitError(e) };
      }
    }),
  );
}

/** 헤드리스 실행: worktree의 변경을 커밋하고, base 이후 변경만 본 트리에 반영한다 (충돌이면 아무것도 쓰지 않는다). */
export function applyWorktree(store: Store, path: string, base: string, message: string, share: string[]): { ok: boolean; files: string[]; commit: string; error?: string } {
  const commit = commitWorkspace(path, message, share);
  return store.withTreeLock(() => {
    const p = planApply(store, path, base, commit);
    if (!p.ok) return { ok: false, files: p.files, commit, error: p.error };
    const r = installPlan(store, p.plan);
    return r.ok ? { ok: true, files: p.files, commit } : { ok: false, files: p.files, commit, error: r.error };
  });
}

export function removeWorktree(store: Store, member: string): void {
  const path = worktreePath(store.root, slot(store, member));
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
