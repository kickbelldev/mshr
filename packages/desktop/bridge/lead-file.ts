/** 작업의 폴더에 있는 리드의 기록. 앱(requests.ts)과, 리드를 띄우는 프로그램(lead.ts)이 함께 읽고 쓴다. */
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { physical, replaceFile } from "@mshr/core";
import { isInside, placesOf, readWork, saveWork, workDir, workGraph, type Work, type WorkTree } from "@mshr/project";
import type { AgentName } from "./agents.js";
import type { Span } from "./context.js";
import type { Trees } from "./folders.js";

export interface LeadFile {
  agent: AgentName;
  /** 사용자가 고른 모델. 없으면 에이전트의 설정을 따른다. */
  model?: string;
  session: string;
  /** 마지막으로 띄운 프로세스. PID가 재사용됐는지 시작 시각으로 가린다. */
  process?: { pid: number; started: string };
  /** 리드가 도는 동안 사용자가 더 쓴 말. 이번 차례가 끝나면 보낸다. */
  later?: string[];
  /** 사용자가 계획을 먼저 보기로 했고, 아직 시작하라고 하지 않았다. */
  review?: boolean;
  /** 앱 밖에서 하던 일을 이어받았다. taken: 사용자가 먼저 하던 에이전트의 몫까지 가져오라고 했다. */
  joined?: "left" | "taken";
  /** 맡길 때와, 일이 끝나 쉬고 있을 때의 폴더(placesOf)마다의 내용(folders.ts의 treesOf). 도는 동안에는 end가 없다. */
  base?: Trees;
  end?: Trees;
  /** 프로젝트의 컨텍스트 폴더를 언제부터 언제까지 썼는가. */
  context?: Span;
  /** 사용자가 이 일에 쓰라고 고른 스킬. 어느 작업에 줄지는 리드가 정한다. */
  skills?: string[];
  /** 웹에서 찾아보아도 된다고 했다. */
  web?: boolean;
  /** 새 스킬을 써 달라는 요청. 그래프를 만들지 않고 초안 하나를 쓴다. */
  makes?: "skill";
}
export type Record_ = Work & LeadFile;

const fileOf = (id: string) => join(workDir(id), "lead.json");
/** 폴더 없이 맡긴 일의 결과를 두는 곳. 작업의 폴더 안에 있어, 작업을 지우면 함께 사라진다. */
const RESULTS = "results";
export const resultsOf = (id: string): string => join(workDir(id), RESULTS);
/** 폴더 없이 맡긴 일인가. */
export const isLoose = ({ id, folders }: Pick<Work, "id" | "folders">): boolean => folders.length === 1 && basename(folders[0]!) === RESULTS && dirname(folders[0]!) === physical(workDir(id));
/** 작업의 지도가 있는 자리. */
export const placeOfWork = (work: Work): { cwd: string; graph: string } => (work.graph ? { cwd: work.graph.root, graph: work.graph.name } : { cwd: placesOf(work)[0]!, graph: workGraph(work.id) });
/** 그 작업의 리드가 찍은 것 그대로인 파일. */
export const eventsOf = (id: string): string => join(workDir(id), "lead.jsonl");

export function readLead(id: string, work = readWork(id)): Record_ | undefined {
  try {
    return work && { ...(JSON.parse(readFileSync(fileOf(id), "utf8")) as LeadFile), ...work };
  } catch {
    return undefined;
  }
}

/** 리드의 것만 적는다. 작업이 어느 프로젝트의 것인지는 그새 바뀌었을 수 있다. */
export function saveLead({ id, agent, model, session, process, later, review, joined, base, end, context, skills, web, makes }: Record_): void {
  replaceFile(fileOf(id), JSON.stringify({ agent, model, session, process, later, review, joined, skills, web, makes, context, base, end } satisfies LeadFile, null, 1) + "\n");
}

/** 그 사이 작업을 다른 프로젝트로 옮겼을 수 있어 다시 읽고 적는다. */
export function keepTrees(id: string, trees: WorkTree[]): void {
  const work = readWork(id);
  if (work) saveWork({ ...work, trees });
}

/** 원래 폴더와 새로 맞춘 worktree에서는, 이제부터 바뀐 것을 그 내용과 견준다. */
export const baseAfter = ({ folders, trees = [] }: Record_, base: Trees = {}, fresh: WorkTree[]): Trees =>
  Object.fromEntries(placesOf({ folders, trees: fresh }).flatMap((place) => {
    const tree = fresh.find(({ path }) => isInside(place, path));
    const same = !tree || trees.some(({ path, synced, gone }) => path === tree.path && synced === tree.synced && !gone);
    const content = same ? base[place] : tree.synced;
    return content ? [[place, content] as const] : [];
  }));
