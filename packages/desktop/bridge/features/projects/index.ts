/** 프로젝트를 만들고 고치고 지운다. */
import { physical } from "@mshr/core";
import { canPart, saveProject, type Project } from "@mshr/project";
import type { Actions, App } from "../../app.js";
import { labeled, type Labeled } from "../../here.js";

/** 새 요청에서 고를 폴더. apart: worktree를 만들 수 있다. setup: worktree를 만들면 먼저 돌릴 준비 명령. */
export interface Registered extends Labeled { apart: boolean; setup: string }
export interface Listed { id: string; name: string; folders: Registered[] }

/** 저장한 프로젝트. 그새 지워졌으면 null. */
export type ProjectsOutput = { saved: string | null };
export interface ProjectsCommands {
  /** 프로젝트를 만들거나(id가 null) 고친다. */
  project: { id: string | null; name: string; folders: { path: string; setup: string }[] };
  remove: { id: string };
}

/** forget: 프로젝트와 함께, 거기서 고른 것까지 지운다. */
export function projectsFeature({ here, env, send, list }: App<ProjectsOutput>, { forget }: { forget: (projects: Project[], id: string) => void }) {
  /** worktree를 만들 수 있는 것으로 확인한 폴더. 아닌 폴더는 사용자가 저장소로 만들 수 있어 다시 본다. */
  const parting = new Set<string>();
  async function registered({ folders: paths, setup }: Project): Promise<Registered[]> {
    const given = await env;
    await Promise.all(paths.map(async (path) => { if (!parting.has(path) && await canPart(path, given)) parting.add(path); }));
    return labeled(paths).map((folder) => ({ ...folder, apart: parting.has(folder.path), setup: setup[folder.path] ?? "" }));
  }

  const actions: Actions<ProjectsCommands> = {
    project: ({ id, name, folders }) => {
      const setup = Object.fromEntries(folders.map((folder) => [physical(folder.path), folder.setup]));
      const saved = saveProject({ ...(id ? { id } : {}), name, folders: folders.map(({ path }) => path), setup });
      void list().then(() => send({ saved: saved?.id ?? null }));
    },
    remove: ({ id }) => { forget(here.projects, id); void list(); },
  };
  return { actions, listed: (): Promise<Listed[]> => Promise.all(here.projects.map(async (one) => ({ id: one.id, name: one.name, folders: await registered(one) }))) };
}
