import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

import { physical, replaceFile } from "@mshr/core";
import { stateHome } from "./state-home.js";

/**
 * 맡긴 일 하나. <상태 폴더>/works/<id>/ 하나가 작업 하나이고, 그 안에 지도의 기록과 로그까지 함께 있다.
 * 폴더 안의 모양은 저장소의 .mshr/과 같아 Store가 그대로 읽는다. 그래프 이름은 "@<id>"다 (msh -g @<id>).
 *
 * 어느 프로젝트의 일인지는 여기 적은 project 하나뿐이다. 프로젝트는 자기 작업을 적지 않고, 도는 에이전트에게 프로젝트를 정해 넘기지도 않는다.
 * 그래서 도는 중에도 이 값만 바꾸면 다른 프로젝트로 옮겨진다. 프로젝트가 필요하면 그때마다 다시 읽는다.
 */
export interface WorkTree {
  /** 원래 저장소의 맨 위 폴더 */
  repo: string;
  path: string;
  /** 여기까지는 원래 폴더와 맞췄다 (Git 트리). 이 뒤로 바뀐 것이 아직 넣지 않은 것이다. */
  synced: string;
  /** 원래 폴더나 브랜치에 마지막으로 넣은 시각 */
  at?: number;
  /** 원래 폴더 대신 넣은 브랜치와, 그때의 내용 */
  branch?: { name: string; tree: string };
  /** 올린 풀 리퀘스트의 주소와 브랜치, 거기까지 올린 내용. 원래 폴더에 넣은 뒤에도 남는다. */
  pull?: { url: string; branch: string; tree: string };
  /** 다 넣고 오래돼 치웠다. 더 시키면 다시 만든다. */
  gone?: true;
}

/** 작업마다 원래 저장소 대신 고치는 worktree(<작업의 폴더>/trees/<저장소 이름>/)를 둘 수 있다. */
export interface Work {
  id: string;
  /** 속한 프로젝트의 id. 없거나 지워진 프로젝트면 어디에도 속하지 않는다. */
  project?: string;
  /** 사용자가 지은 이름. 없으면 지도의 제목이나 맡긴 말로 부른다. */
  title?: string;
  /** 사용자가 목록에서 치워 두었다. 다시 시키면 풀린다. */
  archived?: true;
  /** 맡긴 폴더의 물리 경로. 첫 폴더에서 시작한다. 프로젝트의 목록이 바뀌어도 그대로다. */
  folders: string[];
  /** 이 작업만의 worktree. 있으면 그 저장소의 폴더에서는 여기서 일한다(placesOf). 없으면 맡긴 폴더에서 바로 고친다. */
  trees?: WorkTree[];
  /** 사용자의 폴더에서 바로 고칠지 worktree로 옮길지 에이전트가 정한다 (worktree-ask.ts). 없으면 사용자가 정한 대로다. */
  apart?: "auto";
  /** 맡긴 말 */
  text: string;
  /** 맡긴 시각 */
  at: number;
  /** 예약이 맡긴 일이면 그 예약의 id. 예약은 그새 지워졌을 수 있다. */
  schedule?: string;
  /** 사용자가 정한 비용 상한 (달러). 리드와 그 서브에이전트가 쓴 것을 앱이 센다. */
  limit?: number;
  /** 지도가 이 폴더가 아니라 저장소의 .mshr/에 있으면 그 자리 (터미널에서 만든 지도를 프로젝트로 옮긴 것). name ""는 기본 그래프. */
  graph?: { root: string; name: string };
}

/** 시각으로 시작해 이름 순서가 곧 맡긴 순서다. 모양을 좁게 두어 사용자가 지은 그래프 이름과 겹치지 않는다. */
const ID = /^\d{14}-[0-9a-f]{4}$/;
const home = () => join(stateHome(), "works");

export function newWorkId(now = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  return `${local.slice(0, 19).replace(/\D/g, "")}-${randomUUID().slice(0, 4)}`;
}

export const workGraph = (id: string): string => `@${id}`;
/** 그래프 이름이 가리키는 작업의 id. 작업이 아니면 undefined. */
export const workIdOf = (graph: string | undefined): string | undefined =>
  graph?.startsWith("@") && ID.test(graph.slice(1)) ? graph.slice(1) : undefined;

/** path가 folder이거나 그 안에 있는가. */
export const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** 실제로 일하는 폴더: 맡긴 폴더마다, worktree가 있으면 그 안의 같은 자리. */
export function placesOf({ folders, trees = [] }: Pick<Work, "folders" | "trees">): string[] {
  return folders.map((folder) => {
    // 저장소 안에 다른 저장소가 있으면 안쪽 것이 그 폴더의 저장소다.
    const [tree] = trees.filter(({ repo, gone }) => !gone && isInside(folder, repo)).sort((a, b) => b.repo.length - a.repo.length);
    return tree ? join(tree.path, relative(tree.repo, folder)) : folder;
  });
}

export const missingWork = (graph: string): string => `no work ${graph}: the mshr app did not start it, or it was removed`;

export function workDir(id: string): string {
  if (!ID.test(id)) throw new Error(`invalid work id "${id}"`);
  return join(home(), id);
}

/** 폴더 없이 맡긴 일의 결과를 두는 곳. 작업의 폴더 안에 있어, 작업을 지우면 함께 사라진다. */
const RESULTS = "results";
export const resultsOf = (id: string): string => join(workDir(id), RESULTS);
/** 폴더 없이 맡긴 일인가. */
export const isLoose = ({ id, folders }: Pick<Work, "id" | "folders">): boolean => folders.length === 1 && basename(folders[0]!) === RESULTS && dirname(folders[0]!) === physical(workDir(id));

/** 작업의 지도가 있는 자리. */
export const placeOfWork = (work: Work): { cwd: string; graph: string } => (work.graph ? { cwd: work.graph.root, graph: work.graph.name } : { cwd: placesOf(work)[0]!, graph: workGraph(work.id) });

export function readWork(id: string): Work | undefined {
  if (!ID.test(id)) return undefined;
  try {
    const { project, title, archived, folders, trees, apart, text, at, schedule, limit, graph } = JSON.parse(readFileSync(join(home(), id, "work.json"), "utf8")) as Partial<Work>;
    if (typeof text !== "string" || typeof at !== "number" || !Array.isArray(folders) || !folders.length || !folders.every((f) => typeof f === "string")) return undefined;
    return {
      id, folders, text, at,
      ...(typeof project === "string" ? { project } : {}),
      ...(typeof title === "string" && title ? { title } : {}),
      ...(archived === true ? { archived } : {}),
      ...(Array.isArray(trees) && trees.every((tree) => [tree?.repo, tree?.path, tree?.synced].every((v) => typeof v === "string")) ? { trees } : {}),
      ...(apart === "auto" ? { apart } : {}),
      ...(typeof schedule === "string" ? { schedule } : {}),
      ...(typeof limit === "number" && limit > 0 ? { limit } : {}),
      ...(typeof graph?.root === "string" && typeof graph.name === "string" ? { graph: { root: graph.root, name: graph.name } } : {}),
    };
  } catch {
    return undefined;
  }
}

/** 최근 것부터. */
export function listWorks(max = Infinity): Work[] {
  let ids: string[];
  try {
    ids = readdirSync(home()).filter((id) => ID.test(id));
  } catch {
    return [];
  }
  return ids.sort().reverse().slice(0, max).flatMap((id) => readWork(id) ?? []);
}

export function saveWork(work: Work): Work {
  const dir = workDir(work.id);
  // 로그에 비밀 값이 찍힐 수 있다.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  replaceFile(join(dir, "work.json"), JSON.stringify(work, null, 1) + "\n");
  return work;
}

/** 사용자가 정하는 것만 바꾼다: 프로젝트(undefined면 어디에도 속하지 않게), 이름, 보관, 비용 상한(undefined면 없앤다). 기록은 그 자리에 있고, 도는 일은 그대로 돈다. */
export function amendWork(id: string, change: Partial<Pick<Work, "project" | "title" | "archived" | "limit">>): Work | undefined {
  const work = readWork(id);
  return work && saveWork({ ...work, ...change });
}
