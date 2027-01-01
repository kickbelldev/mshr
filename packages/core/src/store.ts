import { unlockWorker } from "./worker-file.js";
import { refreshSnapshot } from "./graph-snapshot.js";
import { randomUUID } from "node:crypto";
import { assertValidGraphName, graphName } from "./commands.js";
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
import { replaceFile } from "./atomic-file.js";
import { holdsDirLock, unlockDirs, withDirLock } from "./dir-lock.js";
import { appendEvent, EventReader } from "./journal.js";
import { basename, dirname, join, resolve } from "node:path";
import type { Event, TimedEvent } from "./events.js";
import { upper } from "./upper.js";

export interface CacheEntry {
  outputHash: string;
  summary: string;
  exitCode?: number;
  result?: unknown;
  /** 선언한 산출물(outputs) 파일 전체의 해시. 캐시를 쓸 때 지금 파일과 비교한다. */
  outputs?: string;
  /** agent 노드와, 뒤에 agent 노드가 있는 명령: 그 산출물의 [경로, 내용 해시]. 끝낸 뒤 어느 파일을 고쳤는지 알아본다 (hand-edits.ts). */
  files?: [string, string][];
  /** 결과를 낸 때 (cachePut이 적는다). */
  made?: string;
}

export const STATE_DIR = ".mshr";
const EVENTS = "events.jsonl";

export { assertValidGraphName, graphName, InvalidGraphNameError } from "./commands.js";

/** name 그래프의 폴더. name이 없으면 기본 그래프 (환경을 보지 않는다). */
function graphDir(root: string, name: string | undefined): string {
  if (!name) return join(root, STATE_DIR);
  return upper.placeOf(name)?.dir ?? join(root, STATE_DIR, "graphs", assertValidGraphName(name));
}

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

/** from에서 부른 name 그래프가 일하는 폴더. .mshr/ 밖의 그래프는 어디서 불러도 자기 폴더에서 일한다. 없으면 null. */
export function graphRoot(from: string, name: string | undefined): string | null {
  const place = name && upper.placeOf(name);
  return place ? place.root() : projectRoot(from);
}

/**
 * .mshr/ 전체를 git에서 뺀다 (이 파일 자신도). 로그에 찍힌 비밀 값이 `git add -A`로 올라가지 않게 한다.
 * 프로젝트의 .gitignore는 건드리지 않는다. 이미 있는 파일은 사용자가 고친 것일 수 있어 그대로 둔다.
 */
function ignoreState(root: string): void {
  try {
    writeFileSync(join(root, STATE_DIR, ".gitignore"), "*\n", { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
  }
}

/**
 * 그래프 하나의 기록. 프로젝트 루트의 .mshr/이나 위층이 정한 자리(upper.ts)에 있다. 파일만 쓰고 DB는 없다.
 * root는 일하는 폴더, dir은 기록이 있는 폴더다. 둘이 떨어져 있을 수 있으므로 기록의 경로는 늘 dir에서 만든다.
 */
export class Store {
  readonly dir: string;
  readonly graph: string | undefined;

  private readonly reader: EventReader;

  /** null explicitly selects the default graph, independent of the process environment. */
  constructor(readonly root: string, name: string | null = graphName() ?? null) {
    this.graph = name || undefined;
    this.dir = graphDir(root, this.graph);
    this.reader = new EventReader(this.eventsPath);
  }

  /** root 프로젝트에 그래프가 있나 (name이 없으면 기본 그래프). 그래프가 있다는 판단은 여기서만 한다. */
  static has(root: string, name?: string): boolean {
    const path = join(graphDir(root, name), EVENTS);
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }

  /** 이미 있는 그래프를 연다. 없으면 null. */
  static open(from: string, name: string | undefined): Store | null {
    const root = graphRoot(from, name);
    return root !== null && Store.has(root, name) ? new Store(root, name ?? null) : null;
  }

  /** 이 프로젝트에 있는 이름 있는 그래프들. */
  static graphs(root: string): string[] {
    const dir = join(root, STATE_DIR, "graphs");
    return existsSync(dir) ? readdirSync(dir).filter((n) => Store.has(root, n)) : [];
  }

  /** root에 지금 고른 그래프를 만든다. .mshr/ 밖의 그래프면 그 자리에 만든다. */
  static init(root: string): Store {
    const name = graphName();
    const place = name && upper.placeOf(name);
    const at = place ? place.root() : physical(root);
    if (place && at === null) throw new Error(place.missing);
    const store = new Store(at!);
    mkdirSync(join(store.dir, "runs"), { recursive: true });
    mkdirSync(join(store.dir, "cache"), { recursive: true });
    mkdirSync(join(store.treeRoot, STATE_DIR), { recursive: true });
    ignoreState(store.treeRoot);
    appendFileSync(store.eventsPath, "");
    return store;
  }

  /** from이 속한 프로젝트(projectRoot)의 그래프. 그 프로젝트에 요청한 그래프가 없으면 null (상위 프로젝트로 넘어가지 않는다). */
  static find(from: string): Store | null {
    // worktree에서 일하는 멤버는 프로젝트 밖에 있으므로 MSHR_ROOT로 찾는다.
    const env = process.env.MSHR_ROOT;
    if (env && Store.has(env, graphName())) return new Store(physical(env));
    return Store.open(from, graphName());
  }

  /** 기록이 일하는 폴더의 .mshr/이 아닌 곳에 있는가. 에이전트에게 그 폴더를 따로 열어 줘야 한다. */
  get isAway(): boolean {
    return upper.placeOf(this.graph ?? "") !== undefined;
  }

  /** 본 트리의 잠금을 두는 프로젝트 루트. 작업의 폴더가 어느 프로젝트의 안쪽이면 그 프로젝트의 그래프들과 같은 잠금을 쓴다. */
  private get treeRoot(): string {
    return projectRoot(this.root) ?? this.root;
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
    mkdirSync(join(this.treeRoot, STATE_DIR), { recursive: true });
    ignoreState(this.treeRoot);
    return withDirLock(join(this.treeRoot, STATE_DIR, "tree.lock"), fn, opts.timeoutMs);
  }

  /** 이 프로세스가 지금 그래프 잠금을 쥐고 있는가. */
  get locked(): boolean {
    return holdsDirLock(join(this.dir, "graph.lock"));
  }

  /**
   * 남은 잠금을 지운다 (msh unlock). 지운 소유자, 잠금이 없으면 undefined.
   * 같은 호스트에서 살아 있는 소유자의 잠금은 지우지 않는다. 지우는 것은 확인한 그 잠금뿐이다 (removeInstance).
   */
  unlock(corruptWorker = false): string | undefined {
    if (corruptWorker) return unlockWorker(this, true);
    const locks = unlockDirs([join(this.dir, "graph.lock"), join(this.treeRoot, STATE_DIR, "tree.lock")]);
    const worker = unlockWorker(this);
    return [locks, worker].filter(Boolean).join(", ") || undefined;
  }

  /**
   * 이벤트 하나를 기록한다. 늘 그래프 잠금 안에서 쓴다 (밖에서 부르면 이 한 줄만 잠근다).
   * 배정을 바꾸는 이벤트(claim, release, stage, applied, agent 노드의 finish)는 assign.ts의 transition만 만든다.
   */
  append(event: Event): void {
    if (!this.locked) return this.withLock(() => this.append(event));
    if (event.type === "plan") ignoreState(this.treeRoot); // 예전 버전이 만든 .mshr/에도 다음 계획 때 생긴다.
    appendEvent(this.eventsPath, event.type === "plan" ? { ...event, planId: randomUUID() } : event);
    if (event.type === "plan" || event.type === "patch") refreshSnapshot(this.dir, event.graph);
  }

  /** Returns cached read-only `TimedEvent` objects for this graph; callers must not mutate them in place. */
  events(): TimedEvent[] {
    return this.reader.read();
  }

  /**
   * 기록과 다른 상태 파일(worker.pid, members.json)을 같은 시점의 것으로 함께 읽는다. 잠금은 잡지 않는다.
   * 따로 읽으면 그 사이에 끝난 일 때문에 옛 기록과 새 파일이 섞인다: 노드는 돌고 있는데 워커가 없거나,
   * 배정은 남았는데 멤버가 없어 끝난 그래프를 멈춘 것으로 본다. 파일을 고치는 쪽은 늘 기록을 먼저 남기므로
   * (워커는 노드를 끝낸 뒤 물러나고, 멤버는 배정을 거둔 뒤 지워진다), 읽는 동안 기록이 늘지 않았으면 둘은 어긋나지 않는다.
   */
  observe<T>(read: () => T): { events: TimedEvent[]; seen: T } {
    for (let events = this.events(); ; ) {
      const seen = read();
      const latest = this.events();
      if (latest.length === events.length) return { events, seen };
      events = latest;
    }
  }

  runDir(id: string): string {
    const dir = join(this.dir, "runs", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  logPath(id: string): string {
    return join(this.runDir(id), "log");
  }

  /**
   * 헤드리스 에이전트가 하는 일의 기록 (한 줄에 하나, 에이전트가 찍은 JSON 그대로). 도는 동안 늘어난다.
   * 결과와 오류는 log에 있고 뒤의 작업은 그것만 읽는다. 이것은 사람이 볼 때만 쓴다.
   */
  stepsPath(id: string): string {
    return join(this.dir, "runs", id, "steps.jsonl");
  }

  /** 노드의 마지막 출력 파일 (절대 경로). 없거나 비었으면 undefined. */
  outputLog(id: string): string | undefined {
    const path = resolve(this.dir, "runs", id, "log");
    return existsSync(path) && statSync(path).size > 0 ? path : undefined;
  }

  cacheGet(key: string): CacheEntry | null {
    const path = join(this.dir, "cache", `${key}.json`);
    try {
      const entry = JSON.parse(readFileSync(path, "utf8")) as CacheEntry;
      // 때를 적지 않던 판의 결과는 파일을 쓴 때로 본다.
      return { ...entry, made: entry.made ?? statSync(path).mtime.toISOString() };
    } catch (err) {
      if (err instanceof SyntaxError || (err as NodeJS.ErrnoException)?.code === "ENOENT") return null; // 없거나 이전 버전의 쓰기가 중단된 캐시는 다시 계산한다.
      throw err;
    }
  }

  cachePut(key: string, entry: CacheEntry, logFrom?: string): void {
    const base = join(this.dir, "cache", key);
    if (logFrom && existsSync(logFrom)) copyFileSync(logFrom, `${base}.log`);
    replaceFile(`${base}.json`, JSON.stringify({ ...entry, made: new Date().toISOString() }) + "\n");
  }

  /** 캐시에 저장된 로그를 노드의 runs/ 디렉터리로 되살린다. */
  restoreLog(key: string, id: string): void {
    const from = join(this.dir, "cache", `${key}.log`);
    // 되살린 결과를 낸 실행의 것이 아니다.
    rmSync(this.stepsPath(id), { force: true });
    if (existsSync(from)) copyFileSync(from, this.logPath(id));
    else writeFileSync(this.logPath(id), "");
  }
}
