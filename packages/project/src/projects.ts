import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { physical, projectRoot, replaceFile } from "@mshr/core";
import { dropEmptyContext, openContext } from "./context.js";
import { stateHome } from "./state-home.js";
import { isLoose, listWorks, placesOf, readWork, workIdOf, type Work } from "./works.js";

/**
 * 사용자가 이름을 붙이고 저장소와 폴더를 여러 개 등록해 둔 것. <상태 폴더>/projects/<id>/project.json 하나가 프로젝트 하나다.
 * 그래프가 사는 폴더(store.ts의 projectRoot, .mshr/가 있는 곳)와는 다르다: 프로젝트 하나에 그런 폴더가 여러 개 있고,
 * 한 폴더가 여러 프로젝트에 들어갈 수도 있다. 저장소에는 아무것도 적지 않는다.
 */
export interface Project {
  id: string;
  name: string;
  /** 등록한 폴더의 물리 경로. 앞에 있는 것부터 쓴다: 여러 폴더에 걸친 일은 첫 폴더에서 시작한다. */
  folders: string[];
  /** 폴더마다, 그 폴더의 worktree를 만들면 에이전트보다 먼저 돌릴 셸 명령 (의존성 설치 등). */
  setup: Record<string, string>;
  /** 만든 시각 */
  at: number;
  /** 이 프로젝트의 것을 두는 폴더 */
  dir: string;
}

const ID = /^[a-z0-9-]+$/;
const home = () => join(stateHome(), "projects");

function read(id: string): Project | undefined {
  const dir = join(home(), id);
  try {
    const { name, folders, setup, at } = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")) as Partial<Project>;
    if (typeof name !== "string" || typeof at !== "number" || !Array.isArray(folders) || !folders.every((f) => typeof f === "string")) return undefined;
    return { id, name, folders, setup: commandsOf(setup, folders), at, dir };
  } catch {
    return undefined;
  }
}

/** 등록한 폴더의 것만, 비어 있지 않은 명령만. */
const commandsOf = (setup: unknown, folders: string[]): Record<string, string> =>
  Object.fromEntries(Object.entries((setup ?? {}) as Record<string, unknown>).flatMap(([path, command]) => {
    const folder = physical(path);
    return typeof command === "string" && command.trim() && folders.includes(folder) ? [[folder, command.trim()]] : [];
  }));

/** 만든 순서대로. */
export function listProjects(): Project[] {
  let ids: string[];
  try {
    ids = readdirSync(home()).filter((id) => ID.test(id));
  } catch {
    return [];
  }
  return ids.flatMap((id) => read(id) ?? []).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** id가 없으면 새로 만든다. 그새 지워진 프로젝트를 고치면 undefined. setup을 주지 않으면 있던 대로 둔다. */
export function saveProject({ id, name, folders: given, setup }: { id?: string; name: string; folders: string[]; setup?: Record<string, string> }): Project | undefined {
  const old = id === undefined ? undefined : ID.test(id) ? read(id) : undefined;
  if (id !== undefined && !old) return undefined;
  const made = old ?? { id: randomUUID().slice(0, 8), at: Date.now() };
  const dir = join(home(), made.id);
  const folders = [...new Set(given.map(physical))];
  const project = { id: made.id, name: name.trim(), folders, setup: commandsOf(setup ?? old?.setup, folders), at: made.at };
  mkdirSync(dir, { recursive: true });
  replaceFile(join(dir, "project.json"), JSON.stringify(project, null, 1) + "\n");
  openContext({ dir });
  return { ...project, dir };
}

/** 목록에서 지운다. 등록한 폴더는 건드리지 않고, 프로젝트의 폴더에 다른 것(스킬, 컨텍스트에 쓴 것)이 있으면 그것도 남긴다. */
export function removeProject(id: string): void {
  if (!ID.test(id)) return;
  rmSync(join(home(), id, "project.json"), { force: true });
  dropEmptyContext({ dir: join(home(), id) });
  try {
    rmdirSync(join(home(), id));
  } catch {
    // 다른 것이 남아 있다.
  }
}

/** 작업의 worktree마다 돌릴 준비 명령과, 돌릴 자리. 원래 폴더에서 바로 고치는 곳에서는 돌리지 않는다. */
export function setupOf(work: Work): { cwd: string; command: string }[] {
  const setup = work.project && ID.test(work.project) ? read(work.project)?.setup : undefined;
  const places = placesOf(work);
  return work.folders.flatMap((folder, i) => (setup?.[folder] && places[i] !== folder ? [{ cwd: places[i]!, command: setup[folder] }] : []));
}

/** path가 저장소의 연결된 worktree 안이면, 그 저장소의 본 폴더에서 같은 자리. 본 폴더이거나 저장소가 아니면 undefined. */
function inMainCheckout(path: string): string | undefined {
  for (let dir = path; ; dir = dirname(dir)) {
    try {
      // 연결된 worktree의 .git은 폴더가 아니라 "gitdir: <본 폴더>/.git/worktrees/<이름>"이라고 적힌 파일이다.
      const git = resolve(dir, readFileSync(join(dir, ".git"), "utf8").replace(/^gitdir:\s*/, "").trim());
      return dirname(git).endsWith(join(sep, ".git", "worktrees")) ? physical(join(dirname(dirname(dirname(git))), relative(dir, path))) : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EISDIR" || dirname(dir) === dir) return undefined;
    }
  }
}

/** 폴더 path에서 하는 일이 속한 프로젝트. 바로 그 폴더를 등록한 것부터 오고, 같은 저장소의 다른 worktree를 등록한 것이 마지막에 온다. */
export function projectsOf(path: string, projects: Project[] = listProjects()): Project[] {
  const here = physical(path);
  const main = inMainCheckout(here);
  const near = (main && main !== here ? [here, main] : [here]).flatMap((at) => [
    (folder: string) => at === folder,
    // 하위 폴더를 등록했어도 그래프는 그 위의 .mshr/에 있을 수 있다.
    (folder: string) => at === projectRoot(folder),
    (folder: string) => at.startsWith(folder.endsWith(sep) ? folder : folder + sep),
  ]);
  return [...new Set(near.flatMap((fits) => projects.filter((project) => project.folders.some(fits))))];
}

/**
 * 일이 어느 프로젝트의 것인지 정하는 하나뿐인 규칙. 화면의 목록, 에이전트에게 여는 컨텍스트, msh가 모두 이것으로 묻는다.
 * 작업에 적힌 프로젝트가 먼저다. 적힌 것이 없거나 그 프로젝트가 지워졌으면, 사용자가 맡긴 폴더를 등록한 첫 프로젝트다.
 * worktree에서 고치는 일도 맡긴 폴더로 찾는다. 폴더 없이 맡긴 일의 폴더는 앱이 만든 것이라 찾는 데 쓰지 않는다.
 * at: 작업, 또는 가리키는 작업이 없는 그래프가 사는 폴더. 여러 일에 물을 때 같은 폴더는 한 번만 찾는다.
 */
export function projectFinder(projects: Project[] = listProjects()): (at: Work | string) => Project | undefined {
  const known = new Map<string, Project | undefined>();
  const near = (path: string) => {
    if (!known.has(path)) known.set(path, projectsOf(path, projects)[0]);
    return known.get(path);
  };
  return (at) => {
    if (typeof at === "string") return near(at);
    return projects.find(({ id }) => id === at.project) ?? (isLoose(at) ? undefined : near(at.folders[0]!));
  };
}

/** 이 그래프를 지도로 쓰는 작업. 저장소의 .mshr/에 있는 지도도 가리키는 작업이 있을 수 있다. */
export function workOfGraph(root: string, graph: string | undefined): Work | undefined {
  const id = workIdOf(graph);
  if (id) return readWork(id);
  const at = physical(root);
  return listWorks().find((work) => work.graph && work.graph.name === (graph ?? "") && physical(work.graph.root) === at);
}

/** 그래프의 작업에 적어 둔 프로젝트의 id. 적어 둔 것이 없으면 undefined: 일하는 폴더로 프로젝트를 찾는다(projectsOf). */
export const projectOfGraph = (root: string, graph: string | undefined): string | undefined => workOfGraph(root, graph)?.project;

/** 그래프의 일이 속한 프로젝트. */
export const projectHere = (root: string, graph: string | undefined): Project | undefined => projectFinder()(workOfGraph(root, graph) ?? root);
