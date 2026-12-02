import { graphName, mshCommand } from "./commands.js";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Event, TimedEvent } from "./events.js";

export interface CacheEntry {
  outputHash: string;
  summary: string;
  exitCode?: number;
  result?: unknown;
  /** 선언한 산출물(outputs) 파일 전체의 해시. 캐시를 쓸 때 지금 파일과 비교한다. */
  outputs?: string;
}

export const STATE_DIR = ".mshr";
const EVENTS = "events.jsonl";

export { graphName } from "./commands.js";

/** name 그래프의 폴더. name이 없으면 기본 그래프 (환경을 보지 않는다). */
const graphDir = (root: string, name: string | undefined): string => (name ? join(root, STATE_DIR, "graphs", name) : join(root, STATE_DIR));

/** 지금 고른 그래프(-g, MSHR_GRAPH)의 폴더. */
export function stateDir(root: string, name = graphName()): string {
  return graphDir(root, name);
}

/**
 * 경로의 정규 이름: 심볼릭 링크를 푼 물리 경로. 최근 기록·세션 기록·비교가 모두 이 이름을 쓴다.
 * 아직 없는 경로도 있는 데까지 풀고 나머지를 붙인다 (macOS의 /var → /private/var 아래 새 폴더도 같은 이름).
 */
export function physical(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(physical(parent), basename(abs));
  }
}

/** dir 자체가 프로젝트 루트인가 (.mshr/가 있다). */
export const isProject = (dir: string): boolean => existsSync(join(dir, STATE_DIR));

/**
 * from이 속한 프로젝트 루트: 위로 올라가며 처음 만나는 .mshr/가 있는 폴더 (물리 경로). 없으면 null.
 * 프로젝트 경계는 여기서만 정한다: 그래프 찾기(Store.find), 새 그래프 만들기, 최근 기록, MCP 지도가 모두 이것을 쓴다.
 * 하위 프로젝트가 있으면 그 안에서는 상위 프로젝트로 넘어가지 않는다 (요청한 그래프가 없으면 없는 것이다).
 */
export function projectRoot(from: string): string | null {
  for (let dir = physical(from); ; dir = dirname(dir)) {
    if (isProject(dir)) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** 프로젝트 루트의 .mshr/ 디렉터리. 파일만 쓰고 DB는 없다. */
export class Store {
  readonly dir: string;
  readonly graph: string | undefined;

  constructor(readonly root: string, name = graphName()) {
    this.graph = name;
    this.dir = stateDir(root, name);
  }

  /** root 프로젝트에 그래프가 있나 (name이 없으면 기본 그래프). 그래프가 있다는 판단은 여기서만 한다. */
  static has(root: string, name?: string): boolean {
    return existsSync(join(graphDir(root, name), EVENTS));
  }

  /** 이 프로젝트에 있는 이름 있는 그래프들. */
  static graphs(root: string): string[] {
    const dir = join(root, STATE_DIR, "graphs");
    return existsSync(dir) ? readdirSync(dir).filter((n) => Store.has(root, n)) : [];
  }

  static init(root: string): Store {
    const store = new Store(physical(root));
    mkdirSync(join(store.dir, "runs"), { recursive: true });
    mkdirSync(join(store.dir, "cache"), { recursive: true });
    if (!existsSync(store.eventsPath)) writeFileSync(store.eventsPath, "");
    return store;
  }

  /** from이 속한 프로젝트(projectRoot)의 그래프. 그 프로젝트에 요청한 그래프가 없으면 null (상위 프로젝트로 넘어가지 않는다). */
  static find(from: string): Store | null {
    // worktree에서 일하는 멤버는 프로젝트 밖에 있으므로 MSHR_ROOT로 찾는다.
    const env = process.env.MSHR_ROOT;
    if (env && Store.has(env, graphName())) return new Store(physical(env));
    const root = projectRoot(from);
    return root !== null && Store.has(root, graphName()) ? new Store(root) : null;
  }

  get eventsPath(): string {
    return join(this.dir, EVENTS);
  }

  /**
   * 그래프를 읽고 고쳐 쓰는 동안 다른 msh 프로세스가 끼어들지 못하게 잠근다 (그래프마다 하나).
   * 같은 프로세스 안의 중첩은 그대로 실행한다.
   */
  withLock<T>(fn: () => T, opts: { timeoutMs?: number } = {}): T {
    return withDirLock(join(this.dir, "graph.lock"), fn, opts.timeoutMs);
  }

  /**
   * 본 트리(작업 디렉터리)에 쓰는 동안 잠근다. 저장소에 하나라서 이름 있는 그래프들끼리도 차례로 쓴다.
   * 그래프 잠금과 함께 쥘 때는 늘 그래프 잠금 → 본 트리 잠금 순서다.
   */
  withTreeLock<T>(fn: () => T, opts: { timeoutMs?: number } = {}): T {
    return withDirLock(join(this.root, STATE_DIR, "tree.lock"), fn, opts.timeoutMs);
  }

  /** 이 프로세스가 지금 그래프 잠금을 쥐고 있는가. */
  get locked(): boolean {
    return HELD.has(join(this.dir, "graph.lock"));
  }

  /**
   * 남은 잠금을 지운다 (msh unlock). 지운 소유자, 잠금이 없으면 undefined.
   * 같은 호스트에서 살아 있는 소유자의 잠금은 지우지 않는다. 지우는 것은 확인한 그 잠금뿐이다 (removeInstance).
   */
  unlock(): string | undefined {
    let removed: string | undefined;
    for (const lock of [join(this.dir, "graph.lock"), join(this.root, STATE_DIR, "tree.lock")]) {
      if (!existsSync(lock)) continue;
      const owner = readOwner(lock);
      if (owner && owner.host === hostname() && pidAlive(owner.pid)) {
        throw new Error(`the lock ${lock} is held by pid ${owner.pid}, which is still running; nothing removed`);
      }
      // 소유자 기록이 없는 잠금은 이 버전이 만들지 않는다 (예전 버전이나 손으로 만든 것). 막 생긴 것이면 두고 본다.
      if (!owner && ageOf(lock) <= OWNERLESS_STALE_MS) throw new Error(`the lock ${lock} has no owner recorded and was just created; nothing removed`);
      if (!removeInstance(lock, owner?.id)) throw new Error(`the lock ${lock} changed or is being cleared by another msh; try again`);
      removed ??= owner ? `pid ${owner.pid} on ${owner.host}` : "unknown owner";
    }
    return removed;
  }

  /**
   * 이벤트 하나를 기록한다. 늘 그래프 잠금 안에서 쓴다 (밖에서 부르면 이 한 줄만 잠근다).
   * 배정을 바꾸는 이벤트(claim, release, stage, applied, agent 노드의 finish)는 assign.ts의 transition만 만든다.
   */
  append(event: Event): void {
    if (!this.locked) return this.withLock(() => this.append(event));
    const line = JSON.stringify({ ...event, ts: new Date().toISOString() });
    appendFileSync(this.eventsPath, line + "\n");
    if (event.type === "plan") {
      writeFileSync(join(this.dir, "graph.json"), JSON.stringify(event.graph, null, 2) + "\n");
    }
  }

  events(): TimedEvent[] {
    const text = existsSync(this.eventsPath) ? readFileSync(this.eventsPath, "utf8") : "";
    const out: TimedEvent[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line) as TimedEvent);
      } catch {
        // 쓰는 중인 마지막 줄은 무시한다.
      }
    }
    return out;
  }

  runDir(id: string): string {
    const dir = join(this.dir, "runs", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  logPath(id: string): string {
    return join(this.runDir(id), "log");
  }

  /** 노드의 마지막 출력 파일 (절대 경로). 없거나 비었으면 undefined. */
  outputLog(id: string): string | undefined {
    const path = resolve(this.dir, "runs", id, "log");
    return existsSync(path) && statSync(path).size > 0 ? path : undefined;
  }

  cacheGet(key: string): CacheEntry | null {
    const path = join(this.dir, "cache", `${key}.json`);
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as CacheEntry;
  }

  cachePut(key: string, entry: CacheEntry, logFrom?: string): void {
    const base = join(this.dir, "cache", key);
    if (logFrom && existsSync(logFrom)) copyFileSync(logFrom, `${base}.log`);
    writeFileSync(`${base}.json`, JSON.stringify(entry) + "\n");
  }

  /** 캐시에 저장된 로그를 노드의 runs/ 디렉터리로 되살린다. */
  restoreLog(key: string, id: string): void {
    const from = join(this.dir, "cache", `${key}.log`);
    if (existsSync(from)) copyFileSync(from, this.logPath(id));
    else writeFileSync(this.logPath(id), "");
  }
}

/** 이 프로세스가 지금 쥐고 있는 잠금 경로. */
const HELD = new Set<string>();

interface LockOwner {
  pid: number;
  host: string;
  /** 이번 잠금 하나의 id. 해제와 회수는 이 값을 대조한다. */
  id: string;
}

/** 소유자 기록이 아직 없는 잠금을 버려진 것으로 볼 때까지 (mkdir 직후 기록을 쓰기 전에 죽은 경우). */
const OWNERLESS_STALE_MS = 10_000;

function readOwner(lock: string): LockOwner | undefined {
  try {
    const o = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")) as LockOwner;
    return typeof o.pid === "number" && typeof o.id === "string" ? o : undefined;
  } catch {
    return undefined;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: 살아 있지만 신호를 보낼 권한이 없다
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const ageOf = (dir: string): number => {
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * 잠금 디렉터리를 잡는다. 소유자를 먼저 적은 임시 디렉터리를 제자리로 rename한다:
 * 비어 있지 않은 디렉터리 위로는 rename이 실패하므로 잡기는 원자적이고, 소유자 없이 잡힌 잠금은 생기지 않는다.
 */
function acquire(lock: string): LockOwner | undefined {
  const me: LockOwner = { pid: process.pid, host: hostname(), id: randomUUID() };
  const tmp = `${lock}.${me.id}.tmp`;
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "owner.json"), JSON.stringify(me));
  try {
    renameSync(tmp, lock);
    return me;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    rmSync(tmp, { recursive: true, force: true });
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "EISDIR" || code === "EPERM") return undefined;
    throw e;
  }
}

/**
 * 잠금 디렉터리를 지운다. 먼저 자기만 아는 이름으로 rename해 자리에서 한 번에 치운다:
 * 안의 파일부터 지우면 잠시 빈 디렉터리가 남고, 다른 프로세스의 잡기(rename)가 그 위로 들어와 서로 엉킨다.
 */
function discard(dir: string): void {
  const tomb = `${dir}.${randomUUID()}.gone`;
  try {
    renameSync(dir, tomb);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  rmSync(tomb, { recursive: true, force: true });
}

/** 내가 잡은 잠금일 때만 지운다. 살아 있는 소유자의 잠금은 누구도 회수하지 않으므로, 확인 뒤 지우기 사이에 바뀌지 않는다. */
function release(lock: string, me: LockOwner): void {
  if (readOwner(lock)?.id === me.id) discard(lock);
}

/**
 * 잠금이 버려졌는가: 같은 호스트의 소유자 프로세스가 죽었다. 살아 있는 소유자는 오래 쥐고 있어도(멈춰 있어도) 버려진 것이 아니다.
 * 다른 호스트의 잠금은 살았는지 알 수 없어 회수하지 않는다 (공유 파일 시스템에서 여러 호스트가 함께 쓰는 것은 지원하지 않는다).
 * 소유자 기록이 없는 잠금(예전 버전이 남긴 것)은 오래됐을 때만.
 */
function staleOwner(lock: string): { owner: LockOwner | undefined } | undefined {
  if (!existsSync(lock)) return undefined;
  const owner = readOwner(lock);
  if (!owner) return ageOf(lock) > OWNERLESS_STALE_MS ? { owner } : undefined;
  if (owner.host !== hostname()) return undefined;
  return pidAlive(owner.pid) ? undefined : { owner };
}

/**
 * 잠금 lock의 인스턴스 id(죽은 소유자의 것)를 지운다. 지웠으면 true.
 *
 * 그 인스턴스를 지울 권리는 "lock.reclaim-<id>" 잠금을 잡은 한 프로세스에게만 있다. 소유자는 죽었으므로
 * 이 잠금을 쥔 동안 자리에 있는 인스턴스는 바뀌지 않는다: 확인한 잠금과 지우는 잠금이 늘 같다.
 * 늦게 온 쪽은 자리에 다른 인스턴스(새 소유자)가 있으면 아무것도 지우지 않는다.
 * reclaim-<id>를 쥔 프로세스가 죽으면 그 잠금도 같은 방식으로 치운다 (한 단계 아래).
 */
function removeInstance(lock: string, id: string | undefined): boolean {
  const sub = `${lock}.reclaim-${id ?? "none"}`;
  const me = acquire(sub);
  if (!me) {
    reclaimIfStale(sub);
    return false;
  }
  try {
    if (!existsSync(lock) || readOwner(lock)?.id !== id) return false;
    discard(lock);
    return true;
  } finally {
    release(sub, me);
  }
}

/** 버려진 잠금(같은 호스트에서 소유자가 죽음)을 회수한다. 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않는다. */
function reclaimIfStale(lock: string): void {
  const stale = staleOwner(lock);
  if (stale) removeInstance(lock, stale.owner?.id);
}

/** 디렉터리 잠금: 소유자를 적은 채 원자적으로 잡고(acquire), 버려진 것만 회수하고, 자기 것만 푼다. */
function withDirLock<T>(lock: string, fn: () => T, timeoutMs = 70_000): T {
  // 같은 프로세스 안에서 이미 쥐고 있으면 그대로 실행한다 (자기 잠금을 기다리다 막히지 않게).
  if (HELD.has(lock)) return fn();
  mkdirSync(dirname(lock), { recursive: true });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  let me: LockOwner | undefined;
  for (;;) {
    me = acquire(lock);
    if (me) break;
    reclaimIfStale(lock);
    if (Date.now() > deadline) {
      const owner = readOwner(lock);
      throw new Error(
        `could not lock ${lock}` +
          (owner
            ? ` (held by pid ${owner.pid} on ${owner.host}; if that process is gone, run ${mshCommand("unlock")})`
            : ` (no owner recorded; if no msh is running, run ${mshCommand("unlock")})`),
      );
    }
    Atomics.wait(wait, 0, 0, 5);
  }
  HELD.add(lock);
  try {
    return fn();
  } finally {
    HELD.delete(lock);
    release(lock, me);
  }
}
