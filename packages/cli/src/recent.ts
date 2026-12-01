import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * 최근에 msh를 쓴 프로젝트 목록 (~/.local/state/mshr/projects.json).
 * 데스크톱 앱 사이드바처럼 프로젝트를 모르는 채로 열리는 화면이 어느 그래프를 보여 줄지 고를 때 쓴다.
 * 기록은 덤이다: 실패해도 명령은 그대로 성공한다.
 */
export type RecentProject = { path: string; at: number };

const MAX = 20;

/** MSHR_STATE_DIR > $XDG_STATE_HOME/mshr > ~/.local/state/mshr */
export const stateHome = (): string =>
  process.env.MSHR_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "mshr");

const file = () => join(stateHome(), "projects.json");

function load(): RecentProject[] {
  try {
    const list = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((p): p is RecentProject => typeof p?.path === "string" && typeof p?.at === "number") : [];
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

export function recordProject(path: string, at = Date.now()): void {
  try {
    const list = [{ path, at }, ...load().filter((p) => p.path !== path)].slice(0, MAX);
    mkdirSync(stateHome(), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(list, null, 1) + "\n");
    renameSync(tmp, file());
  } catch {
    // 기록 못 해도 괜찮다.
  }
}
