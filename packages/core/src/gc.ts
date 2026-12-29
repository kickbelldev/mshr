import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readMembersStrict } from "./session.js";
import { deriveState } from "./state.js";
import { STATE_DIR, Store } from "./store.js";
import { listWorks, placesOf, workDir, workGraph } from "./works.js";
import {
  cleanRefPrefix,
  deleteRef,
  isGitRepo,
  keptRefPrefix,
  listMshrRefs,
  listWorktreePaths,
  planRefPrefix,
  pruneWorktrees,
  readKeptWorktreesStrict,
} from "./worktree.js";

/**
 * msh gc: 더 쓰지 않는 상태를 치운다. 무엇이 살아 있는지의 판단은 모두 여기서 한다 (CLI는 결과를 보여 주기만 한다).
 *
 * 그래프마다 (그래프 잠금 안에서):
 *   - cache/: 지금 노드의 key나 runs/<노드>/key.json이 가리키지 않는 항목 중 days일보다 오래된 것.
 *   - runs/: 그래프에서 지워진 노드의 폴더, 살아 있는 노드에 남은 지난 배정의 upstream-<token>.json·result-<token>.json.
 * 저장소 전체 (그래프 잠금 → 본 트리 잠금 안에서):
 *   - 이 그래프의 tmp/ (임시 인덱스는 본 트리 잠금 안에서만 만든다).
 *   - 주인이 없는 refs/mshr/clean/<id>, 진행 중인 반영 계획이 아닌 refs/mshr/plans/...
 *     살아 있는지는 이 프로젝트의 모든 그래프(기본과 이름 있는 것)를 보고 정한다: 다른 그래프의 것을 지우지 않는다.
 *   - refs/mshr/kept/ (반영되지 않은 작업)는 kept: true일 때만 지운다. 아니면 목록만 돌려준다.
 *   - git worktree prune.
 * 무엇을 지울지 모두 정한 뒤에 지운다: 판단 도중 실패하면(예: 읽을 수 없는 members.json) 아무것도 지우지 않고 던진다.
 */
export interface GcOptions {
  /** 지우지 않고 지울 것만 돌려준다. */
  dryRun?: boolean;
  /** refs/mshr/kept/*도 지운다 (반영되지 않은 작업을 버린다). */
  kept?: boolean;
  /** 이보다 오래된(일) 참조 없는 캐시 항목만 지운다. 기본 7. */
  days?: number;
  /** 지금 시각 (ms). 테스트용. */
  now?: number;
}

export interface GcResult {
  dryRun: boolean;
  /** 지운(또는 지울) 캐시 키. */
  cacheRemoved: string[];
  /** 지운 runs/ 아래 폴더 이름 (지워진 노드, 없는 멤버의 _member-<이름>). */
  runDirsRemoved: string[];
  /** 지난 배정의 파일 ("<노드>/<파일>"). */
  claimFilesRemoved: string[];
  /** 남은 임시 파일 (그래프 폴더 기준 상대 경로: tmp/…, cache/….tmp). */
  tmpFilesRemoved: string[];
  /** 주인이 없는 refs/mshr/clean/*. */
  cleanRefsRemoved: string[];
  /** 진행 중인 반영 계획이 아닌 refs/mshr/plans/*. */
  planRefsRemoved: string[];
  /** 찾은 refs/mshr/kept/* 전부 (정렬). */
  keptRefs: string[];
  /** 지운 refs/mshr/kept/* (kept: true일 때만). */
  keptRefsRemoved: string[];
  /** git worktree prune을 실행했다 (Git 저장소이고 dryRun이 아닐 때). */
  worktreePruned: boolean;
}

const DAY_MS = 86_400_000;
/** cache/의 *.tmp는 잠금 없이 쓰는 중일 수 있다 (엔진의 캐시 기록): 최소 이만큼 지난 것만 치운다. */
const TMP_GRACE_MS = 3_600_000;
const CLAIM_FILE = /^(?:upstream|result)-.+\.json$/;
const TEMP_INDEX = /^index-\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.lock)?$/i;
const MEMBER_DIR = "_member-";

const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};
const mtime = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

interface LocalPlan {
  cache: { key: string; files: string[] }[];
  cacheTmp: string[];
  runDirs: string[];
  claimFiles: string[];
}

function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(canonicalPath(parent), basename(abs));
  }
}

function readKeyStrict(runsDir: string, id: string): string | undefined {
  const path = join(runsDir, id, "key.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new Error(`could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`corrupted ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`corrupted ${path}: expected a JSON object`);
  }
  const key = (raw as { key?: unknown }).key;
  if (typeof key !== "string" || key === "") {
    throw new Error(`corrupted ${path}: expected a non-empty string key`);
  }
  return key;
}

/** 이 그래프의 cache/와 runs/에서 지울 것 (지우지 않는다). */
function planLocal(store: Store, days: number, now: number): LocalPlan {
  const state = deriveState(store.events());
  const live = new Set(Object.keys(state.graph?.nodes ?? {}));
  const members = new Set(Object.keys(readMembersStrict(store)));
  const runsDir = join(store.dir, "runs");

  const referenced = new Set<string>();
  for (const ns of state.nodes.values()) if (typeof ns.key === "string" && ns.key !== "") referenced.add(ns.key);
  for (const id of live) {
    const key = readKeyStrict(runsDir, id);
    if (key !== undefined) referenced.add(key);
  }

  const cutoff = days * DAY_MS;
  const cacheDir = join(store.dir, "cache");
  const byKey = new Map<string, string[]>();
  const cacheTmp: string[] = [];
  for (const f of entries(cacheDir)) {
    const filePath = join(cacheDir, f);
    let isFile: boolean;
    try {
      isFile = lstatSync(filePath).isFile();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!isFile) continue;
    if (f.endsWith(".tmp")) {
      const t = mtime(filePath);
      if (t !== undefined && now - t >= Math.max(cutoff, TMP_GRACE_MS)) cacheTmp.push(f);
      continue;
    }
    const m = /^(.+)\.(json|log)$/.exec(f);
    if (!m) continue;
    byKey.set(m[1]!, [...(byKey.get(m[1]!) ?? []), f]);
  }
  const cache: LocalPlan["cache"] = [];
  for (const [key, files] of [...byKey].sort(([a], [b]) => a.localeCompare(b))) {
    if (referenced.has(key)) continue;
    // 나이는 항목(.json)의 것으로, .json 없이 남은 .log면 그것으로.
    const t = mtime(join(cacheDir, files.includes(`${key}.json`) ? `${key}.json` : `${key}.log`));
    if (t !== undefined && now - t >= cutoff) cache.push({ key, files });
  }

  const runDirs: string[] = [];
  const claimFiles: string[] = [];
  for (const entry of entries(runsDir)) {
    const entryDir = join(runsDir, entry);
    let isDir: boolean;
    try {
      isDir = lstatSync(entryDir).isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!isDir) continue;
    if (!live.has(entry) && !state.nodes.has(entry)) {
      // 멤버 터미널의 시작 지침(_member-<이름>/boot.md)은 등록부에 있는 멤버의 것을 남긴다.
      if (!(entry.startsWith(MEMBER_DIR) && members.has(entry.slice(MEMBER_DIR.length)))) runDirs.push(entry);
      continue;
    }
    const ns = state.nodes.get(entry);
    const active = ns?.status === "claimed" ? ns.claimToken : undefined;
    const keep = active ? new Set([`upstream-${active}.json`, `result-${active.slice(0, 12)}.json`]) : new Set<string>();
    for (const f of entries(entryDir)) {
      const claimPath = join(entryDir, f);
      let isFile: boolean;
      try {
        isFile = lstatSync(claimPath).isFile();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (isFile && CLAIM_FILE.test(f) && !keep.has(f)) claimFiles.push(`${entry}/${f}`);
    }
  }
  return { cache, cacheTmp, runDirs, claimFiles };
}

interface RepoPlan {
  stores: Store[];
  tmpFiles: string[];
  cleanRefs: string[];
  planRefs: string[];
  keptRefs: string[];
  git: boolean;
}

const GRAPH_STATE_FILES = ["events.jsonl", "members.json", "kept-worktrees.json"];

function hasAnyStrict(dir: string, files: string[]): boolean {
  let found = false;
  for (const f of files) {
    try {
      if (statSync(join(dir, f)).isFile()) found = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return found;
}

/**
 * 이 프로젝트의 모든 그래프(기본, `.mshr/graphs/<이름>`, 같은 폴더에서 일하는 앱의 작업, store 포함)를 찾는다.
 * 디렉터리나 상태 파일을 읽을 수 없으면 ENOENT만 없는 것으로 보고, 권한·I/O 오류는 그대로 던져 삭제를 막는다.
 */
function projectStores(store: Store): Store[] {
  const all: Store[] = [store];
  if (hasAnyStrict(join(store.root, STATE_DIR), GRAPH_STATE_FILES)) {
    all.push(new Store(store.root, null));
  }
  for (const work of listWorks()) {
    if (placesOf(work)[0] === store.root && hasAnyStrict(workDir(work.id), GRAPH_STATE_FILES)) all.push(new Store(store.root, workGraph(work.id)));
  }
  const graphsRoot = join(store.root, STATE_DIR, "graphs");
  let dirents;
  try {
    dirents = readdirSync(graphsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [...new Map(all.map((s) => [canonicalPath(s.dir), s])).values()];
    }
    throw error;
  }
  for (const d of dirents) {
    const dir = join(graphsRoot, d.name);
    let isDir: boolean;
    try {
      isDir = d.isDirectory() || (d.isSymbolicLink() && statSync(dir).isDirectory());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!isDir) continue;
    if (hasAnyStrict(dir, GRAPH_STATE_FILES)) {
      all.push(new Store(store.root, d.name));
    }
  }
  return [...new Map(all.map((s) => [canonicalPath(s.dir), s])).values()];
}

/** 저장소 전체에서 지울 것 (지우지 않는다). */
function planRepo(store: Store): RepoPlan {
  const git = isGitRepo(store.root);
  const cleanPrefix = cleanRefPrefix(store.root);
  const planPrefix = planRefPrefix(store.root);
  const keptPrefix = keptRefPrefix(store.root);

  // ref를 먼저 읽고 살아 있는 쪽을 나중에 읽는다. worktree는 만든 뒤에 clean ref를 붙이므로(ensureWorktree),
  // 그 사이 새로 생긴 ref라도 그 worktree는 뒤의 목록에 잡힌다.
  const clean = git ? listMshrRefs(store.root, cleanPrefix) : [];
  const plans = git ? listMshrRefs(store.root, planPrefix) : [];
  const kept = git ? listMshrRefs(store.root, keptPrefix) : [];

  const stores = projectStores(store);
  const tmpDir = join(store.dir, "tmp");
  // 임시 인덱스(withTempIndex)는 index-<pid>-<uuid> 이름만 쓴다. 멤버가 --file용으로 둔 tmp/ 글은 건드리지 않는다.
  const tmpFiles = entries(tmpDir).filter((f) => TEMP_INDEX.test(f)).map((f) => `tmp/${f}`);

  const liveClean = new Set<string>();
  const livePlans = new Set<string>();
  for (const s of stores) {
    for (const m of Object.values(readMembersStrict(s))) liveClean.add(m.session);
    for (const k of readKeptWorktreesStrict(s)) liveClean.add(basename(k.path));
    for (const ns of deriveState(s.events()).nodes.values()) {
      if (ns.status === "claimed" && ns.stagedPlan?.ref) livePlans.add(ns.stagedPlan.ref);
    }
  }
  if (!git) return { stores, tmpFiles, cleanRefs: [], planRefs: [], keptRefs: [], git: false };

  const worktrees = listWorktreePaths(store.root);
  for (const p of worktrees.paths) liveClean.add(basename(p));
  const cleanScope = `${cleanPrefix}/`;
  const cleanRefs = worktrees.exact
    ? clean.filter((ref) => ref.startsWith(cleanScope) && !liveClean.has(ref.slice(cleanScope.length)))
    : [];
  const planRefs = plans.filter((ref) => ![...livePlans].some((prefix) => ref.startsWith(`${prefix}/`)));
  return { stores, tmpFiles, cleanRefs, planRefs, keptRefs: kept, git: true };
}

function buildResult(dryRun: boolean, dropKept: boolean, local: LocalPlan, repo: RepoPlan & { pruned: boolean }): GcResult {
  return {
    dryRun,
    cacheRemoved: local.cache.map((c) => c.key),
    runDirsRemoved: local.runDirs,
    claimFilesRemoved: local.claimFiles,
    tmpFilesRemoved: [...repo.tmpFiles, ...local.cacheTmp.map((f) => `cache/${f}`)],
    cleanRefsRemoved: repo.cleanRefs,
    planRefsRemoved: repo.planRefs,
    keptRefs: repo.keptRefs,
    keptRefsRemoved: dropKept ? repo.keptRefs : [],
    worktreePruned: repo.pruned,
  };
}

/** 오래된 캐시, 지난 실행 파일, 주인 없는 Git ref를 치운다 (dryRun이면 잠금도 잡지 않고 목록만). */
export function gcStore(store: Store, opts: GcOptions = {}): GcResult {
  const days = opts.days ?? 7;
  if (typeof days !== "number" || !Number.isFinite(days) || days < 0) throw new Error(`gc: days must be a non-negative number (got ${String(opts.days)})`);
  const now = opts.now ?? Date.now();
  const dryRun = opts.dryRun === true;
  const dropKept = opts.kept === true;

  if (dryRun) {
    const repo = planRepo(store);
    const local = planLocal(store, days, now);
    return buildResult(true, dropKept, local, { ...repo, pruned: false });
  }

  return store.withLock(() => {
    const repo = store.withTreeLock(() => {
      const plan = planRepo(store);
      const local = planLocal(store, days, now);
      for (const f of plan.tmpFiles) rmSync(join(store.dir, f), { recursive: true, force: true });
      for (const ref of [...plan.cleanRefs, ...plan.planRefs, ...(dropKept ? plan.keptRefs : [])]) deleteRef(store.root, ref);
      const pruned = plan.git ? pruneWorktrees(store.root) : false;
      return { ...plan, pruned, local };
    });
    const cacheDir = join(store.dir, "cache");
    const runsDir = join(store.dir, "runs");
    for (const { files } of repo.local.cache) for (const f of files) rmSync(join(cacheDir, f), { force: true });
    for (const f of repo.local.cacheTmp) rmSync(join(cacheDir, f), { force: true });
    for (const d of repo.local.runDirs) rmSync(join(runsDir, d), { recursive: true, force: true });
    for (const f of repo.local.claimFiles) rmSync(join(runsDir, f), { force: true });
    return buildResult(false, dropKept, repo.local, repo);
  });
}
