import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * 최근에 msh를 쓴 프로젝트 목록 (~/.local/state/mshr/projects.json).
 * 데스크톱 앱 사이드바처럼 프로젝트를 모르는 채로 열리는 화면이 어느 그래프를 보여 줄지 고를 때 쓴다.
 * 기록은 덤이다: 실패해도 명령은 그대로 성공한다.
 */
/** graph: 마지막으로 쓴 이름 있는 그래프 (msh -g). 없으면 기본 그래프. */
export type RecentProject = { path: string; at: number; graph?: string };

const MAX = 20;

/** MSHR_STATE_DIR > $XDG_STATE_HOME/mshr > ~/.local/state/mshr */
export const stateHome = (): string =>
  process.env.MSHR_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "mshr");

const file = () => join(stateHome(), "projects.json");

function load(): RecentProject[] {
  try {
    const list = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    return Array.isArray(list)
      ? list.filter((p): p is RecentProject => typeof p?.path === "string" && typeof p?.at === "number" && (p.graph === undefined || typeof p.graph === "string"))
      : [];
  } catch {
    return [];
  }
}

/** 아직 .mshr/가 있는 프로젝트만, 최근 것부터. */
export function recentProjects(): RecentProject[] {
  return load()
    .filter((p) => existsSync(join(p.path, ".mshr")))
    .sort((a, b) => b.at - a.at);
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 읽고 고치고 쓰는 동안 잠근다: 두 프로젝트의 msh가 동시에 끝나도 한쪽 기록이 빠지지 않게.
 * 잠금을 못 얻으면(1초) 기록을 건너뛴다. 죽은 프로세스가 남긴 잠금은 5초 뒤 치운다.
 */
function locked(fn: () => void): void {
  const lock = `${file()}.lock`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      closeSync(openSync(lock, "wx"));
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { force: true });
      } catch {
        // 막 풀렸다
      }
      sleepSync(20);
      continue;
    }
    try {
      fn();
    } finally {
      rmSync(lock, { force: true });
    }
    return;
  }
}

export function recordProject(path: string, at = Date.now(), graph?: string): void {
  try {
    mkdirSync(stateHome(), { recursive: true });
    locked(() => {
      const list = [{ path, at, ...(graph ? { graph } : {}) }, ...load().filter((p) => p.path !== path)].slice(0, MAX);
      const tmp = `${file()}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(list, null, 1) + "\n");
      renameSync(tmp, file());
    });
  } catch {
    // 기록 못 해도 괜찮다.
  }
}

/** dir에서 위로 올라가며 처음 만나는 프로젝트 루트 (.mshr/가 있는 폴더). msh가 그래프를 찾는 규칙과 같다. */
export function projectRoot(dir: string): string | undefined {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".mshr"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

/**
 * dir이 속한 프로젝트의 최근 기록. 가장 가까운 프로젝트 루트를 먼저 정하고 그 루트의 기록만 쓴다
 * (하위 폴더에 따로 프로젝트가 있으면 상위 프로젝트의 그래프를 가져오지 않는다).
 * 기록된 그래프가 그새 지워졌으면 기본 그래프로.
 */
export function recentFor(dir: string): RecentProject | undefined {
  const root = projectRoot(dir);
  if (root === undefined) return undefined;
  const hit = recentProjects().find((p) => resolve(p.path) === root);
  if (!hit) return undefined;
  const live = !hit.graph || existsSync(join(root, ".mshr", "graphs", hit.graph, "events.jsonl"));
  return live ? hit : { path: hit.path, at: hit.at };
}
