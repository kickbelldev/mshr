import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { processStart, replaceFile } from "@mshr/core";
import { listProjects, projectFinder, type Project } from "./projects.js";
import { stateHome } from "./state-home.js";
import { readWork, type Work } from "./works.js";

/**
 * 작업의 에이전트가 연결된 도구(MCP)를 쓰기 전에 사용자에게 묻는 것과 그 답, 그리고 묻지 않고 써도 된다고 한 도구의 목록.
 * 묻는 쪽은 에이전트가 부르는 훅이고 답하는 쪽은 앱이라, 둘은 파일로 만난다: <상태 폴더>/tools/<작업 id>/<물음 id>.json과 .answer.json.
 *
 * 목록은 작업마다(allowed.json), 그리고 프로젝트마다(프로젝트의 폴더의 tools.json) 하나씩 둔다. 에이전트의 설정은 바꾸지 않는다.
 * 모두 에이전트에게 열어 주는 폴더(작업의 폴더, 컨텍스트) 밖에 두고, 답하는 CLI 명령도 만들지 않는다: 에이전트가 스스로 허락하게 된다.
 * 그래도 셸을 쓸 수 있는 에이전트를 막지는 못한다. 실수로 부르는 것을 사용자가 먼저 보게 하는 자리다.
 */
export interface ToolAsk {
  id: string;
  /** 에이전트가 부르는 이름: mcp__<서버>__<도구> */
  tool: string;
  input: Record<string, unknown>;
  at: number;
  /** 리드의 서브에이전트가 물었으면 그 번호. 에이전트마다 자기 기록에 적는 것이다. */
  agent?: string;
  /** msh가 띄운 에이전트가 물었으면 그 태스크. */
  node?: string;
}
/** 한 번만, 또는 이 작업이나 이 프로젝트에서 묻지 않고 계속. */
export type Grant = "once" | "work" | "project";
export type ToolAnswer = { allow: true } | { allow: false; note: string };
/** process: 답을 기다리는 프로그램. 끝났으면 들을 쪽이 없다. */
interface Asked extends ToolAsk { process: { pid: number; started: string } }

const ID = /^[0-9a-f-]{36}$/;
const TOOL = /^mcp__.+/;
const homeOf = (work: string) => join(stateHome(), "tools", work);
const listOf = (work: string) => join(homeOf(work), "allowed.json");
const projectList = ({ dir }: Pick<Project, "dir">) => join(dir, "tools.json");

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const toolsIn = (path: string): string[] => {
  const { allowed } = Object(readJson(path)) as { allowed?: unknown };
  return Array.isArray(allowed) ? allowed.filter((tool): tool is string => typeof tool === "string" && TOOL.test(tool)) : [];
};
const keep = (path: string, tools: string[]) => replaceFile(path, JSON.stringify({ allowed: [...new Set(tools)] }, null, 1) + "\n");

/** 이 프로젝트의 작업이 묻지 않고 쓰는 도구. 허락한 순서다. */
export const projectTools = (project: Pick<Project, "dir">): string[] => toolsIn(projectList(project));

/** 이 프로젝트에서 다시 묻게 한다. */
export function revokeTools(project: Pick<Project, "dir">, tools: string[]): void {
  const now = projectTools(project);
  const left = now.filter((tool) => !tools.includes(tool));
  if (left.length !== now.length) keep(projectList(project), left);
}

/** 프로젝트를 지우면 거기서 허락한 것도 잊는다. */
export const dropProjectTools = (project: Pick<Project, "dir">): void => rmSync(projectList(project), { force: true });
/** 작업을 지울 때. */
export const dropWorkTools = (work: string): void => rmSync(homeOf(work), { recursive: true, force: true });

function isAllowed(work: Work, tool: string, projects: Project[]): boolean {
  if (toolsIn(listOf(work.id)).includes(tool)) return true;
  const project = projectFinder(projects)(work);
  return !!project && projectTools(project).includes(tool);
}

const isWaiting = ({ process: { pid, started } }: Asked): boolean => {
  try {
    return processStart(pid) === started;
  } catch {
    return false;
  }
};

/** 물은 것 모두. 먼저 물은 것부터. */
function askedIn(work: string): Asked[] {
  let files: string[];
  try {
    files = readdirSync(homeOf(work));
  } catch {
    return [];
  }
  return files.flatMap((file) => {
    const id = file.replace(/\.json$/, "");
    const asked = ID.test(id) && readJson(join(homeOf(work), file)) as Omit<Asked, "id"> | undefined;
    return asked ? [{ ...asked, id }] : [];
  }).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}
const answerPath = (work: string, id: string) => join(homeOf(work), `${id}.answer.json`);

/** 사용자의 답을 기다리는 것. 물은 프로그램이 끝났거나, 답했거나, 그새 계속 써도 된다고 한 것은 빠진다. */
export function toolAsks(work: Work, projects: Project[] = listProjects()): ToolAsk[] {
  return askedIn(work.id).filter((asked) => readJson(answerPath(work.id, asked.id)) === undefined && !isAllowed(work, asked.tool, projects) && isWaiting(asked)).map(({ process: _, ...ask }) => ask);
}

/** 사용자가 답했다. 이미 답했거나 물은 쪽이 끝났으면 false. */
export function answerTool(work: Work, id: string, answer: { allow: Grant } | { allow: false; note: string }): boolean {
  const ask = toolAsks(work).find((ask) => ask.id === id);
  if (!ask) return false;
  if (answer.allow === "work") keep(listOf(work.id), [...toolsIn(listOf(work.id)), ask.tool]);
  if (answer.allow === "project") {
    const project = projectFinder()(work);
    if (!project) return false;
    keep(projectList(project), [...projectTools(project), ask.tool]);
  }
  const said: ToolAnswer = answer.allow ? { allow: true } : { allow: false, note: answer.note };
  replaceFile(answerPath(work.id, id), JSON.stringify(said) + "\n");
  return true;
}

/** 답을 기다리며 다시 보는 사이 */
const LOOK_MS = 400;

/**
 * 에이전트 대신 묻고 답을 기다린다. 이미 허락한 도구면 바로 돌아온다. 답이 늦어도 끊지 않는다.
 * 이런 작업이 없거나, alive가 거짓이 되면(에이전트가 끝났다) undefined.
 */
export async function askToUse(id: string, ask: Omit<ToolAsk, "id" | "at">, alive: () => boolean = () => true): Promise<ToolAnswer | undefined> {
  const work = readWork(id);
  if (!work || !TOOL.test(ask.tool)) return undefined;
  const allowed = () => {
    // 그 사이 작업을 다른 프로젝트로 옮겼을 수 있다.
    const now = readWork(id);
    return !!now && isAllowed(now, ask.tool, listProjects());
  };
  if (allowed()) return { allow: true };
  const dir = homeOf(id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 답을 듣지 못하고 끝난 것을 치운다.
  for (const old of askedIn(id)) if (!isWaiting(old)) forget(id, old.id);
  const asked: Omit<Asked, "id"> = { ...ask, at: Date.now(), process: { pid: process.pid, started: processStart(process.pid) } };
  const key = randomUUID();
  replaceFile(join(dir, `${key}.json`), JSON.stringify(asked) + "\n");
  try {
    while (alive() && readWork(id)) {
      const answer = readJson(answerPath(id, key)) as ToolAnswer | undefined;
      if (answer) return answer;
      if (allowed()) return { allow: true };
      await new Promise((done) => setTimeout(done, LOOK_MS));
    }
    return undefined;
  } finally {
    forget(id, key);
  }
}

function forget(work: string, id: string): void {
  rmSync(join(homeOf(work), `${id}.json`), { force: true });
  rmSync(answerPath(work, id), { force: true });
}
