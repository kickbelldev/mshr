import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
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

/** 이름 있는 그래프의 상태는 .mshr/graphs/<name>/ 에 따로 둔다 (MSHR_GRAPH 또는 msh -g). */
export function graphName(): string | undefined {
  const g = process.env.MSHR_GRAPH;
  return g && g !== "main" ? g : undefined;
}

export function stateDir(root: string, name = graphName()): string {
  return name ? join(root, STATE_DIR, "graphs", name) : join(root, STATE_DIR);
}

/** 프로젝트 루트의 .mshr/ 디렉터리. 파일만 쓰고 DB는 없다. */
export class Store {
  readonly dir: string;
  readonly graph: string | undefined;

  constructor(readonly root: string, name = graphName()) {
    this.graph = name;
    this.dir = stateDir(root, name);
  }

  /** 이 프로젝트에 있는 이름 있는 그래프들. */
  static graphs(root: string): string[] {
    const dir = join(root, STATE_DIR, "graphs");
    return existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(join(dir, n, "events.jsonl"))) : [];
  }

  static init(root: string): Store {
    const store = new Store(resolve(root));
    mkdirSync(join(store.dir, "runs"), { recursive: true });
    mkdirSync(join(store.dir, "cache"), { recursive: true });
    if (!existsSync(store.eventsPath)) writeFileSync(store.eventsPath, "");
    return store;
  }

  /** from에서 위로 올라가며 .mshr/를 찾는다. */
  static find(from: string): Store | null {
    // worktree에서 일하는 멤버는 프로젝트 밖에 있으므로 MSHR_ROOT로 찾는다.
    const env = process.env.MSHR_ROOT;
    if (env && existsSync(join(stateDir(env), "events.jsonl"))) return new Store(resolve(env));
    let dir = resolve(from);
    for (;;) {
      if (existsSync(join(stateDir(dir), "events.jsonl"))) return new Store(dir);
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  get eventsPath(): string {
    return join(this.dir, "events.jsonl");
  }

  /**
   * 그래프를 읽고 고쳐 쓰는 동안 다른 msh 프로세스가 끼어들지 못하게 잠근다 (mkdir은 원자적).
   * 잠금 안에 소유자(pid, 호스트, 이번 잠금 id)를 적는다. 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않고,
   * 같은 호스트에서 소유자가 죽었을 때만 회수한다. 해제는 자기 잠금일 때만 한다. 같은 프로세스 안의 중첩은 그대로 실행한다.
   */
  withLock<T>(fn: () => T, opts: { timeoutMs?: number } = {}): T {
    const lock = join(this.dir, "graph.lock");
    // 같은 프로세스 안에서 이미 쥐고 있으면 그대로 실행한다 (자기 잠금을 기다리다 막히지 않게).
    if (HELD.has(lock)) return fn();
    const me: LockOwner = { pid: process.pid, host: hostname(), id: randomUUID() };
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + (opts.timeoutMs ?? 70_000);
    for (;;) {
      try {
        mkdirSync(lock);
        writeFileSync(join(lock, "owner.json"), JSON.stringify(me));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        reclaimIfStale(lock);
        if (Date.now() > deadline) {
          const owner = readOwner(lock);
          throw new Error(
            `could not lock ${lock}` +
              (owner
                ? ` (held by pid ${owner.pid} on ${owner.host}; if that process is gone, run msh unlock)`
                : " (no owner recorded yet; if no msh is running, run msh unlock)"),
          );
        }
        Atomics.wait(wait, 0, 0, 5);
      }
    }
    HELD.add(lock);
    try {
      return fn();
    } finally {
      HELD.delete(lock);
      // 내가 쥔 잠금일 때만 지운다 (어떤 이유로든 남의 잠금이 됐으면 건드리지 않는다).
      if (readOwner(lock)?.id === me.id) rmSync(lock, { recursive: true, force: true });
    }
  }

  /** 이 프로세스가 지금 그래프 잠금을 쥐고 있는가. */
  get locked(): boolean {
    return HELD.has(join(this.dir, "graph.lock"));
  }

  /**
   * 남은 잠금을 지운다 (msh unlock). 지운 소유자, 잠금이 없으면 undefined.
   * 회수와 같은 회수 잠금 안에서, 지금 소유자를 다시 확인한 뒤에만 지운다: 같은 호스트에서 살아 있는 소유자나
   * 방금 잡혀 아직 소유자를 적지 않은 잠금은 지우지 않는다 (그 사이 다른 프로세스가 회수해 새로 잡은 잠금을 지우지 않게).
   */
  unlock(): string | undefined {
    const lock = join(this.dir, "graph.lock");
    if (!existsSync(lock)) return undefined;
    return underReclaimGuard(lock, () => {
      let age: number;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        return undefined; // 그 사이 풀림
      }
      const owner = readOwner(lock);
      if (!owner && age <= OWNERLESS_STALE_MS) throw new Error("the graph lock was just taken and is in use; nothing removed");
      if (owner && owner.host === hostname() && pidAlive(owner.pid)) {
        throw new Error(`the graph lock is held by pid ${owner.pid}, which is still running; nothing removed`);
      }
      rmSync(lock, { recursive: true, force: true });
      return owner ? `pid ${owner.pid} on ${owner.host}` : "unknown owner";
    });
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

/**
 * 잠금이 버려졌는가: 같은 호스트의 소유자 프로세스가 죽었거나, 소유자 기록 없이 오래됐다.
 * 다른 호스트의 잠금은 살았는지 알 수 없어 회수하지 않는다 (공유 파일 시스템에서 여러 호스트가 함께 쓰는 것은 지원하지 않는다).
 */
function staleOwner(lock: string): { owner: LockOwner | undefined } | undefined {
  let age: number;
  try {
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return undefined; // 그 사이 풀림
  }
  const owner = readOwner(lock);
  if (!owner) return age > OWNERLESS_STALE_MS ? { owner } : undefined;
  if (owner.host !== hostname()) return undefined;
  return pidAlive(owner.pid) ? undefined : { owner };
}

/**
 * 짧은 회수 잠금 안에서 fn을 실행한다. 회수(reclaimIfStale)와 수동 해제(unlock)가 같은 잠금을 두고 차례로 지우지 않게 한다.
 * 회수 잠금은 몇 밀리초만 쥔다. 오래 남았으면 쥐던 프로세스가 죽은 것이라 치운다.
 */
function underReclaimGuard<T>(lock: string, fn: () => T, wait = true): T | undefined {
  const guard = `${lock}.reclaim`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {
    try {
      mkdirSync(guard);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > OWNERLESS_STALE_MS) rmSync(guard, { recursive: true, force: true });
      } catch {
        // 그 사이 풀림
      }
      if (!wait || i > 400) return undefined;
      Atomics.wait(pause, 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/**
 * 버려진 잠금을 회수한다. 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않는다.
 * 회수 잠금 안에서, 버려졌다고 본 그 소유자의 잠금이 그대로일 때만 지운다:
 * 두 대기자가 같은 버려진 잠금을 보고 차례로 지우다가 뒤의 쪽이 새 소유자의 잠금을 지우지 않게.
 */
function reclaimIfStale(lock: string): void {
  if (!staleOwner(lock)) return;
  underReclaimGuard(
    lock,
    () => {
      const again = staleOwner(lock);
      if (!again) return;
      // 판단한 뒤 바뀌지 않았을 때만 (새 소유자가 들어왔으면 그 id가 다르다)
      if (readOwner(lock)?.id === again.owner?.id) rmSync(lock, { recursive: true, force: true });
    },
    false,
  );
}
