import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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

/** 이름 있는 그래프의 상태는 .mshr/graphs/<name>/ 에 따로 둔다 (MSHR_GRAPH 또는 msh -g). */
export function graphName(): string | undefined {
  const g = process.env.MSHR_GRAPH;
  return g && g !== "main" ? g : undefined;
}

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
   * 그래프를 읽고 고쳐 쓰는 동안 다른 msh 프로세스가 끼어들지 못하게 잠근다 (mkdir은 원자적).
   * 두 멤버가 같은 순간에 msh ask를 하면 둘 다 같은 그래프를 보고 고쳐서 한쪽 변경이 사라졌다.
   * 10초 넘게 남은 잠금은 죽은 프로세스의 것으로 보고 치운다.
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
          if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true });
        } catch {
          // 그 사이 풀림
        }
        if (i > 2000) throw new Error(`could not lock ${lock}`);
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
