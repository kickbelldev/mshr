import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join, sep } from "node:path";

import { replaceFile } from "./atomic-file.js";
import { stateHome } from "./state-home.js";
import { physical, projectRoot } from "./store.js";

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
    const { name, folders, at } = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")) as Partial<Project>;
    if (typeof name !== "string" || typeof at !== "number" || !Array.isArray(folders) || !folders.every((f) => typeof f === "string")) return undefined;
    return { id, name, folders, at, dir };
  } catch {
    return undefined;
  }
}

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

/** id가 없으면 새로 만든다. 그새 지워진 프로젝트를 고치면 undefined. */
export function saveProject({ id, name, folders }: { id?: string; name: string; folders: string[] }): Project | undefined {
  const old = id === undefined ? undefined : ID.test(id) ? read(id) : undefined;
  if (id !== undefined && !old) return undefined;
  const made = old ?? { id: randomUUID().slice(0, 8), at: Date.now() };
  const dir = join(home(), made.id);
  const project = { id: made.id, name: name.trim(), folders: [...new Set(folders.map(physical))], at: made.at };
  mkdirSync(dir, { recursive: true });
  replaceFile(join(dir, "project.json"), JSON.stringify(project, null, 1) + "\n");
  return { ...project, dir };
}

/** 목록에서 지운다. 등록한 폴더는 건드리지 않고, 프로젝트의 폴더에 다른 것이 있으면 그것도 남긴다. */
export function removeProject(id: string): void {
  if (!ID.test(id)) return;
  rmSync(join(home(), id, "project.json"), { force: true });
  try {
    rmdirSync(join(home(), id));
  } catch {
    // 다른 것이 남아 있다.
  }
}

/** 폴더 path에서 하는 일이 속한 프로젝트. 바로 그 폴더를 등록한 것부터 온다. */
export function projectsOf(path: string, projects: Project[] = listProjects()): Project[] {
  const at = physical(path);
  const near = [
    (folder: string) => at === folder,
    // 하위 폴더를 등록했어도 그래프는 그 위의 .mshr/에 있을 수 있다.
    (folder: string) => at === projectRoot(folder),
    (folder: string) => at.startsWith(folder.endsWith(sep) ? folder : folder + sep),
  ];
  return [...new Set(near.flatMap((fits) => projects.filter((project) => project.folders.some(fits))))];
}
