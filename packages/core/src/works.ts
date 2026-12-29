import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { replaceFile } from "./atomic-file.js";
import { stateHome } from "./state-home.js";

/**
 * 맡긴 일 하나. <상태 폴더>/works/<id>/ 하나가 작업 하나이고, 그 안에 지도의 기록과 로그까지 함께 있다.
 * 폴더 안의 모양은 저장소의 .mshr/과 같아 Store가 그대로 읽는다. 그래프 이름은 "@<id>"다 (msh -g @<id>).
 *
 * 어느 프로젝트의 일인지는 여기 적은 project 하나뿐이다. 프로젝트는 자기 작업을 적지 않고, 도는 에이전트에게 프로젝트를 정해 넘기지도 않는다.
 * 그래서 도는 중에도 이 값만 바꾸면 다른 프로젝트로 옮겨진다. 프로젝트가 필요하면 그때마다 다시 읽는다.
 */
export interface Work {
  id: string;
  /** 속한 프로젝트의 id. 없거나 지워진 프로젝트면 어디에도 속하지 않는다. */
  project?: string;
  /** 일하는 폴더의 물리 경로. 첫 폴더에서 시작한다. 프로젝트의 목록이 바뀌어도 그대로다. */
  folders: string[];
  /** 맡긴 말 */
  text: string;
  /** 맡긴 시각 */
  at: number;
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

export const missingWork = (graph: string): string => `no work ${graph}: the mshr app did not start it, or it was removed`;

export function workDir(id: string): string {
  if (!ID.test(id)) throw new Error(`invalid work id "${id}"`);
  return join(home(), id);
}

export function readWork(id: string): Work | undefined {
  if (!ID.test(id)) return undefined;
  try {
    const { project, folders, text, at, graph } = JSON.parse(readFileSync(join(home(), id, "work.json"), "utf8")) as Partial<Work>;
    if (typeof text !== "string" || typeof at !== "number" || !Array.isArray(folders) || !folders.length || !folders.every((f) => typeof f === "string")) return undefined;
    return {
      id, folders, text, at,
      ...(typeof project === "string" ? { project } : {}),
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

/** 다른 프로젝트로 옮긴다 (undefined면 어디에도 속하지 않게). 기록은 그 자리에 있고, 도는 일은 그대로 돈다. */
export function moveWork(id: string, project: string | undefined): Work | undefined {
  const work = readWork(id);
  return work && saveWork({ ...work, project });
}
