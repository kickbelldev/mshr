/** 프로젝트를 만들고 고치고 지운다. */
import { physical } from "@mshr/core";
import { canPart, projectTools, revokeTools, saveProject, type Project } from "@mshr/project";
import type { Actions, App } from "../../app.js";
import { toolName, type ToolName } from "../../entities/agent/tool-name.js";
import { labeled, type Labeled } from "../../here.js";

/** 새 요청에서 고를 폴더. apart: worktree를 만들 수 있다. setup: worktree를 만들면 먼저 돌릴 준비 명령. */
export interface Registered extends Labeled { apart: boolean; setup: string }
/** tools: 이 프로젝트의 작업이 묻지 않고 쓰는 연결된 도구. id는 에이전트가 부르는 이름이다. */
export interface Listed { id: string; name: string; folders: Registered[]; tools: (ToolName & { id: string })[] }

/** 저장한 프로젝트. 그새 지워졌으면 null. */
export type ProjectsOutput = { saved: string | null };
export interface ProjectsCommands {
  /** 프로젝트를 만들거나(id가 null) 고친다. */
  project: { id: string | null; name: string; folders: { path: string; setup: string }[] };
  remove: { id: string };
  /** 이 도구들은 다시 묻는다. */
  revoke: { id: string; tools: string[] };
}

/** forget: 프로젝트와 함께, 거기서 고른 것까지 지운다. */
export function projectsFeature({ here, env, send, list }: App<ProjectsOutput>, { forget }: { forget: (projects: Project[], id: string) => void }) {
  /** worktree를 만들 수 있는 것으로 확인한 폴더. 아닌 폴더는 사용자가 저장소로 만들 수 있어 다시 본다. */
  const parting = new Set<string>();
  const registered = ({ folders: paths, setup }: Project): Registered[] =>
    labeled(paths).map((folder) => ({ ...folder, apart: parting.has(folder.path), setup: setup[folder.path] ?? "" }));

  const actions: Actions<ProjectsCommands> = {
    project: ({ id, name, folders }) => {
      const setup = Object.fromEntries(folders.map((folder) => [physical(folder.path), folder.setup]));
      const saved = saveProject({ ...(id ? { id } : {}), name, folders: folders.map(({ path }) => path), setup });
      void list().then(() => send({ saved: saved?.id ?? null }));
    },
    remove: ({ id }) => { forget(here.projects, id); void list(); },
    revoke: ({ id, tools }) => {
      const project = here.projects.find((one) => one.id === id);
      if (project) revokeTools(project, tools);
      void list();
    },
  };
  return {
    actions,
    /** 폴더마다 worktree를 만들 수 있는지 본다. 로그인 셸의 답을 기다린다. */
    async look(): Promise<void> {
      const given = await env;
      const paths = new Set(here.projects.flatMap(({ folders }) => folders));
      await Promise.all([...paths].map(async (path) => { if (!parting.has(path) && await canPart(path, given)) parting.add(path); }));
    },
    /** 마지막으로 본 대로의 프로젝트들. */
    listed: (): Listed[] => here.projects.map((one) => ({ id: one.id, name: one.name, folders: registered(one), tools: projectTools(one).map((id) => ({ id, ...toolName(id) })) })),
  };
}
