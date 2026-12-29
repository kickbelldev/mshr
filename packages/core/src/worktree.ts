import { replaceFile } from "./atomic-file.js";
import { mshCommand } from "./commands.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { shellQuote } from "./terminal.js";
import { sha256 } from "./hash.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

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

export const IDENT = { GIT_AUTHOR_NAME: "mshr", GIT_AUTHOR_EMAIL: "mshr@localhost", GIT_COMMITTER_NAME: "mshr", GIT_COMMITTER_EMAIL: "mshr@localhost" };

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
/** worktree의 주인: 멤버 세션(이름과 세션 id), 또는 헤드리스 실행 하나(노드 id와 실행 id). */
export type WorktreeOwner = { member: string; session: string } | { run: string; attempt: string };

/**
 * worktree 위치: 프로젝트 밖(캐시 폴더)에 둔다. 안에 두면 테스트 도구의 ** 검색에 잡힌다.
 * 경로는 그래프, 주인 종류, 이름, 고유 id를 각각 따로 된 구성요소로 둔다:
 *   <프로젝트>/default|graphs/<그래프>/members/<멤버>/<세션 id>, .../runs/<노드>/<실행 id>
 * 그래서 같은 이름을 다시 쓴 새 세션, 이름이 겹치는 러너와 멤버, 다른 그래프가 같은 경로를 쓰지 않는다.
 */
export function worktreePath(root: string, graph: string | undefined, owner: WorktreeOwner): string {
  const base = process.env.MSHR_WORKTREES ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "mshr", "worktrees");
  const who = "member" in owner ? ["members", owner.member, owner.session] : ["runs", owner.run, owner.attempt];
  return join(base, `${basename(root)}-${sha256(root).slice(0, 8)}`, ...(graph ? ["graphs", graph] : ["default"]), ...who);
}

/**
 * 본 트리 작업 디렉터리의 지금 내용을 커밋 객체로 만든다 (임시 인덱스 사용, .gitignore와 .mshr 제외).
 * 사용자의 인덱스와 HEAD는 그대로다.
 */
export function snapshotCommit(store: Store): string {
  const root = store.root;
  return withTempIndex(store, (env) => {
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
  });
}

/** 멤버 worktree를 만든다 (detached, 브랜치를 만들지 않는다). share 경로(node_modules 등)는 본 트리로 링크한다. */
export function ensureWorktree(store: Store, owner: WorktreeOwner, share: string[]): string {
  const path = worktreePath(store.root, store.graph, owner);
  if (!existsSync(join(path, ".git"))) {
    rmSync(path, { recursive: true, force: true });
    mkdirSync(dirname(path), { recursive: true });
    const snap = store.withTreeLock(() => snapshotCommit(store));
    git(store.root, ["worktree", "add", "--detach", path, snap]);
    markClean(store, path, snap, false);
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
  /** 지난 작업에서 반영되지 않은 작업이 남아 있었다면, 버리기 전에 남겨 둔 커밋 (refs/mshr/kept/). */
  leftover?: string;
}

/** worktree의 id: 경로의 마지막 구성요소 (멤버면 세션 id, 헤드리스면 시도 id). 고유하다. */
const worktreeId = (path: string) => basename(path);
/** 같은 Git 저장소를 여러 프로젝트(`.mshr/`)나 연결된 worktree가 공유할 때 ref가 겹치지 않게 프로젝트별로 나눈다. */
export const projectRefKey = (root: string): string => sha256(root).slice(0, 12);
export const cleanRefPrefix = (root: string): string => `refs/mshr/clean/${projectRefKey(root)}`;
export const planRefPrefix = (root: string): string => `refs/mshr/plans/${projectRefKey(root)}`;
export const keptRefPrefix = (root: string): string => `refs/mshr/kept/${projectRefKey(root)}`;
const cleanRef = (root: string, path: string) => `${cleanRefPrefix(root)}/${worktreeId(path)}`;
const legacyCleanRef = (path: string) => `refs/mshr/clean/${worktreeId(path)}`;

function readCleanRef(root: string, path: string): { ref: string; commit: string } | undefined {
  for (const ref of [cleanRef(root, path), legacyCleanRef(path)]) {
    try {
      return { ref, commit: git(root, ["rev-parse", "--verify", "--quiet", ref]) };
    } catch {
      // 다음 후보 확인
    }
  }
  return undefined;
}

function matchedLegacyCleanRef(root: string, path: string): { ref: string; commit: string } | undefined {
  const found = readCleanRef(root, path);
  return found?.ref === legacyCleanRef(path) ? found : undefined;
}

function dropLegacyCleanRef(root: string, legacy: { ref: string; commit: string } | undefined): void {
  if (!legacy) return;
  try {
    git(root, ["update-ref", "-d", legacy.ref, legacy.commit]);
  } catch {
    // 이미 바뀌었거나 없음
  }
}

/** 이 worktree의 commit이 본 트리와 같은 지점(맞춘 스냅숏이나 반영된 커밋)이라고 적는다. 보존 판단의 기준이다. */
export function markClean(store: Store, path: string, commit: string, migrateLegacy = true): void {
  const legacy = migrateLegacy ? matchedLegacyCleanRef(store.root, path) : undefined;
  git(store.root, ["update-ref", cleanRef(store.root, path), commit]);
  dropLegacyCleanRef(store.root, legacy);
}

/** 남긴 작업의 ref 이름. */
export const keptRef = (root: string, path: string, commit: string) => `${keptRefPrefix(root)}/${worktreeId(path)}/${commit}`;

/**
 * 작업 보존 규칙 하나 (멤버와 헤드리스 실행이 같이 쓴다). worktree에 본 트리에 반영되지 않은 작업이 있으면
 * 커밋으로 남기고 `refs/mshr/kept/<프로젝트>/<worktree id>/<커밋>`에 붙잡아 둔다 (`git gc`가 치우지 않게).
 * 반영되지 않은 작업 = 커밋하지 않은 수정, 그리고 마지막으로 본 트리와 같았던 지점(markClean) 이후의 커밋
 * (반영하다 충돌한 커밋 포함). 남긴 커밋을 돌려주고, 남길 것이 없으면 undefined.
 * 실패하면 던진다: 부른 쪽은 그 worktree를 맞추거나 지우지 않는다.
 */
export function preserveWork(store: Store, path: string, share: string[]): string | undefined {
  const excl = excludes(path, share);
  if (git(path, ["status", "--porcelain", "--", ".", ...excl]) !== "") {
    git(path, ["add", "-A", "--", ".", ...excl]);
    git(path, ["commit", "--quiet", "--no-verify", "-m", "mshr: unapplied changes"], IDENT);
  }
  const head = git(path, ["rev-parse", "HEAD"]);
  const clean = readCleanRef(store.root, path)?.commit;
  if (head === clean) return undefined;
  git(store.root, ["update-ref", keptRef(store.root, path, head), head]);
  return head;
}

/** 작업을 시작하기 전: 남은 작업을 보존한 뒤 worktree를 본 트리의 지금 내용으로 맞춘다. 돌아오는 base가 done 때 diff의 기준이다. */
export function syncWorktree(store: Store, path: string, share: string[]): SyncResult {
  // 다른 그래프가 본 트리에 쓰는 도중의 모습을 찍지 않게 본 트리 잠금 안에서.
  const snap = store.withTreeLock(() => snapshotCommit(store));
  // 보존하지 못하면 여기서 던진다 (맞추지 않는다: 남은 작업을 덮지 않는다).
  const leftover = preserveWork(store, path, share);
  git(path, ["checkout", "--quiet", "--force", "--detach", snap]);
  markClean(store, path, snap);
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
  /** 반영이 확인될 때까지 두 트리를 붙잡아 두는 ref의 접두어. 계획마다 고유하다 (refs/mshr/plans/<배정 token>/<커밋>). */
  ref: string;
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
export function planApply(store: Store, path: string, from: string, to: string, key: string): PlanResult {
  const files = changedBetween(path, from, to);
  return store.withTreeLock(() =>
    withTempIndex(store, (env): PlanResult => {
      try {
        loadMain(store, env, files);
        const before = gitRaw(store.root, ["write-tree"], env).toString().trim();
        const patch = gitRaw(path, ["diff", "--binary", "--full-index", "--no-renames", from, to]);
        if (patch.length > 0) gitRaw(store.root, ["apply", "--cached", "--whitespace=nowarn", "-"], env, patch);
        const after = gitRaw(store.root, ["write-tree"], env).toString().trim();
        const plan = { paths: files, before, after, ref: `${planRefPrefix(store.root)}/${key}` };
        keepPlan(store, plan);
        return { ok: true, files, plan };
      } catch (e) {
        return { ok: false, files, error: gitError(e) };
      }
    }),
  );
}

const planRef = (plan: ApplyPlan, which: "before" | "after") => `${plan.ref}/${which}`;

/** 반영이 확인될 때까지 계획의 두 트리를 ref로 붙잡아 둔다 (git gc가 참조 없는 객체로 치우지 않게). */
function keepPlan(store: Store, plan: ApplyPlan): void {
  if (plan.paths.length === 0) return;
  gitRaw(store.root, ["update-ref", planRef(plan, "before"), plan.before]);
  gitRaw(store.root, ["update-ref", planRef(plan, "after"), plan.after]);
}

/** 반영이 확인된(applied) 계획의 ref를 놓는다. */
export function dropPlan(store: Store, plan: ApplyPlan): void {
  if (plan.paths.length === 0) return;
  for (const which of ["before", "after"] as const) {
    try {
      gitRaw(store.root, ["update-ref", "-d", planRef(plan, which)]);
    } catch {
      // 이미 없음
    }
  }
}

/**
 * 계획을 본 트리에 설치한다. 이미 들어간 경로는 그대로 두고 나머지만 바꾼다. 경로마다 지금 상태가 계획의 전도 후도 아니면
 * 아무것도 쓰지 않고 충돌. 파일은 Git의 체크아웃이 쓴다 (권한은 git checkout과 같다: 실행 비트는 계획대로, 나머지는 umask).
 * 몇 번을 다시 불러도 결과가 같다. Git이 파일을 쓰는 도중에 멈춘 경우는 보장 범위 밖이라, 충돌 안내에 손으로 되돌리는 명령을 붙인다.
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
        if (moved.length > 0) {
          return {
            ok: false,
            error:
              `changed in the main tree meanwhile: ${moved.join(", ")}. If msh itself stopped while writing them, ` +
              `restore the planned files with: git restore --source=${planRef(plan, "after")} --worktree -- ${moved.map(shellQuote).join(" ")}`,
          };
        }
        gitRaw(store.root, ["read-tree", "-m", "-u", cur, plan.after], env);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: gitError(e) };
      }
    }),
  );
}

/**
 * 본 트리마다 읽은 내용(from)을 to로 바꾼다. 둘 다 Git 트리다. 바뀐 파일은 커밋하지 않은 수정으로 남는다.
 * 읽은 뒤에 같은 곳이 또 바뀐 트리가 하나라도 있으면 어디에도 쓰지 않는다. files: 바꾼 파일, 또는 쓰지 못하게 한 파일.
 */
export function replaceTrees(changes: { store: Store; from: string; to: string }[]): { ok: boolean; files: string[]; error?: string }[] {
  const planned = changes.map(({ store, from, to }) => ({ store, plan: store.withTreeLock(() => planApply(store, store.root, from, to, `tree/${randomUUID()}`)) }));
  try {
    const stuck = planned.some(({ plan }) => !plan.ok);
    return planned.map(({ store, plan }) => {
      if (!plan.ok) return plan;
      // 계획한 뒤에 바뀐 것은 installPlan이 다시 확인한다.
      return stuck ? { ok: false, files: [] } : { files: plan.files, ...store.withTreeLock(() => installPlan(store, plan.plan)) };
    });
  } finally {
    for (const { store, plan } of planned) if (plan.ok) dropPlan(store, plan.plan);
  }
}

/** 헤드리스 실행: worktree의 변경을 커밋하고, base 이후 변경만 본 트리에 반영한다 (충돌이면 아무것도 쓰지 않는다). */
export function applyWorktree(store: Store, path: string, base: string, message: string, share: string[]): { ok: boolean; files: string[]; commit: string; error?: string; warning?: string } {
  const commit = commitWorkspace(path, message, share);
  return store.withTreeLock(() => {
    const p = planApply(store, path, base, commit, `run/${randomUUID()}`);
    if (!p.ok) return { ok: false, files: p.files, commit, error: p.error };
    const r = installPlan(store, p.plan);
    if (!r.ok) {
      dropPlan(store, p.plan);
      return { ok: false, files: p.files, commit, error: r.error };
    }
    // 설치가 끝난 뒤 ref 갱신 실패로 러너를 다시 실행하면 같은 변경을 두 번 적용할 수 있다.
    try {
      dropPlan(store, p.plan);
      markClean(store, path, commit);
    } catch (error) {
      const warning = `changes applied, but could not update worktree refs: ${error instanceof Error ? error.message : String(error)}`;
      return { ok: true, files: p.files, commit, warning };
    }
    return { ok: true, files: p.files, commit };
  });
}

/** 이 팀 멤버(또는 팀 노드를 도는 러너)의 작업 공간 방식. */
export function isolationOf(graph: GraphSpec, team: string): "shared" | "worktree" {
  return graph.teams?.[team]?.isolation ?? graph.org?.isolation ?? "shared";
}

/** worktree에 링크해 함께 쓸 경로. */
export function sharePaths(graph: GraphSpec): string[] {
  return graph.org?.share ?? ["node_modules"];
}

/** 그 경로의 worktree를 지운다. 경로는 주인마다 고유하므로 다른 세션이나 실행의 것을 지우지 않는다. */
export function removeWorktree(store: Store, path: string): void {
  if (!existsSync(path)) return;
  try {
    git(store.root, ["worktree", "remove", "--force", path]);
  } catch {
    rmSync(path, { recursive: true, force: true });
    pruneWorktrees(store.root);
  }
}

/** 보존하지 못해 지우지 않고 남겨 둔 worktree. 정리될 때까지 .mshr/kept-worktrees.json에 남는다. */
export interface KeptWorktree {
  /** 주인 (예: "member alice (session …)", "run build (attempt …)"). 보여 주기용. */
  owner: string;
  path: string;
  error: string;
}
const keptFile = (store: Store) => join(store.dir, "kept-worktrees.json");

/** 남겨 둔 worktree 목록 (읽기 전용). 손상됐으면 빈 목록. */
export function keptWorktrees(store: Store): KeptWorktree[] {
  try {
    return readKeptWorktreesStrict(store);
  } catch {
    return [];
  }
}

/** 남겨 둔 worktree 목록을 엄격히 읽는다: 파일이 없을 때만 빈 목록이고, 손상·읽기 오류는 던진다. */
export function readKeptWorktreesStrict(store: Store): KeptWorktree[] {
  const path = keptFile(store);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`corrupted ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(raw) || raw.some((x) => !x || typeof x !== "object" || typeof (x as KeptWorktree).path !== "string")) {
    throw new Error(`corrupted ${path}: expected an array of kept worktree records`);
  }
  return raw as KeptWorktree[];
}

function editKept(store: Store, fn: (list: KeptWorktree[]) => KeptWorktree[]): void {
  store.withLock(() => {
    replaceFile(keptFile(store), JSON.stringify(fn(keptWorktrees(store)), null, 2) + "\n");
  });
}

/** 남긴 worktree를 다시 정리하는 명령 (살아 있는 세션과 실행은 건드리지 않는다). */
export const RETRY_KEPT_COMMAND = "msh worktrees clean";

/**
 * 주인이 끝난 worktree를 치운다. 먼저 preserveWork로 반영되지 않은 작업을 남기고, 남기는 데 성공했을 때만 지운다.
 * 남기지 못하면 worktree를 그대로 두고 목록(kept-worktrees.json)에 경로와 주인과 이유를 적은 뒤, 그 안내를 담아 던진다.
 * 목록의 worktree는 `msh worktrees clean`(retryKeptWorktrees)이 다시 정리한다.
 * worktree를 지우는 길은 이것 하나다: 멤버 종료, 같은 이름 재등록, 띄우기 실패, 헤드리스 실행의 끝, 남긴 것의 재정리.
 * 남긴 커밋을 돌려준다.
 */
export function retireWorktree(store: Store, path: string, share: string[] = [], owner = path): string | undefined {
  let kept: string | undefined;
  let legacy: { ref: string; commit: string } | undefined;
  if (existsSync(join(path, ".git"))) {
    try {
      const found = matchedLegacyCleanRef(store.root, path);
      kept = preserveWork(store, path, share);
      legacy = found;
    } catch (e) {
      const k: KeptWorktree = { owner, path, error: gitError(e) };
      editKept(store, (list) => [...list.filter((x) => x.path !== path), k]);
      throw new Error(keptHint(k, store.graph));
    }
  }
  removeWorktree(store, path);
  try {
    git(store.root, ["update-ref", "-d", cleanRef(store.root, path)]);
  } catch {
    // 없음
  }
  dropLegacyCleanRef(store.root, legacy);
  if (keptWorktrees(store).some((x) => x.path === path)) editKept(store, (list) => list.filter((x) => x.path !== path));
  return kept;
}

const keptHint = (k: KeptWorktree, graph?: string) =>
  `${k.owner}: kept the worktree ${k.path}: could not save its unapplied work (${k.error}). Fix that (for example a stale index.lock), then run ${mshCommand("worktrees clean", graph)}.`;

/** 남겨 둔 worktree만 다시 정리한다 (살아 있는 멤버와 실행은 건드리지 않는다). 정리한 것과 아직 남은 것의 안내. */
export function retryKeptWorktrees(store: Store, share: string[] = []): { cleaned: KeptWorktree[]; still: string[] } {
  const cleaned: KeptWorktree[] = [];
  const still: string[] = [];
  for (const k of keptWorktrees(store)) {
    try {
      retireWorktree(store, k.path, share, k.owner);
      cleaned.push(k);
    } catch (e) {
      still.push((e as Error).message);
    }
  }
  return { cleaned, still };
}

// ---------------------------------------------------------------------------
// 정리(gc.ts)가 쓰는 Git 조회와 삭제. Git 호출과 오류 처리는 이 모듈에만 둔다.
// ---------------------------------------------------------------------------

/** prefix(예: refs/mshr/clean) 아래의 ref 이름들 (정렬). */
export function listMshrRefs(root: string, prefix: string): string[] {
  const out = git(root, ["for-each-ref", "--format=%(refname)", prefix.replace(/\/+$/, "")]);
  return out === "" ? [] : out.split("\n").filter(Boolean).sort();
}

/** ref 하나를 지운다. 이미 없으면 그대로 둔다 (그 사이 다른 정리가 지웠다). 남아 있는데 못 지웠으면 던진다. */
export function deleteRef(root: string, ref: string): void {
  try {
    git(root, ["update-ref", "-d", ref]);
  } catch (e) {
    try {
      git(root, ["rev-parse", "--verify", "--quiet", ref]);
    } catch {
      return;
    }
    throw new Error(`could not delete ${ref}: ${gitError(e)}`);
  }
}

/**
 * git worktree list --porcelain(-z) 출력에서 경로를 꺼낸다.
 * -z 없는 구버전 Git 출력은 경로 안의 줄바꿈(`…\nlocked archive`)과 속성을 구분할 수 없으므로 exact: false를 반환한다.
 */
export function parsePorcelainWorktrees(output: string, nul = false): { paths: string[]; exact: boolean } {
  const paths = output
    .split(nul ? "\0" : "\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  return { paths, exact: nul };
}

/** 이 저장소에 등록된 worktree들의 경로 (본 트리 포함). */
export function listWorktreePaths(root: string): { paths: string[]; exact: boolean } {
  try {
    return parsePorcelainWorktrees(gitRaw(root, ["worktree", "list", "--porcelain", "-z"]).toString("utf8"), true);
  } catch {
    // -z가 없는 예전 Git (2.36 미만): 줄 단위로 읽는다.
    return parsePorcelainWorktrees(git(root, ["worktree", "list", "--porcelain"]), false);
  }
}

/** 경로가 사라진 worktree의 기록을 치운다 (git worktree prune). 실패해도 던지지 않는다. 실행했으면 true. */
export function pruneWorktrees(root: string): boolean {
  try {
    git(root, ["worktree", "prune"]);
    return true;
  } catch {
    return false;
  }
}
