import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
