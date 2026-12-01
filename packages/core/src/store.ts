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
   * 두 멤버가 같은 순간에 msh ask를 하면 둘 다 같은 그래프를 보고 고쳐서 한쪽 변경이 사라졌다.
   * 60초 넘게 남은 잠금은 죽은 프로세스의 것으로 보고 치운다 (완료 처리가 잠금 안에서 worktree를 반영하므로 넉넉히 둔다).
   */
  withLock<T>(fn: () => T): T {
    const lock = join(this.dir, "graph.lock");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; ; i++) {
      try {
        mkdirSync(lock);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        try {
          if (Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { recursive: true, force: true });
        } catch {
          // 그 사이 풀림
        }
        if (i > 14000) throw new Error(`could not lock ${lock}`);
        Atomics.wait(wait, 0, 0, 5);
      }
    }
    try {
      return fn();
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  append(event: Event): void {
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
