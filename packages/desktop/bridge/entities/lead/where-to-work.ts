/** 어디에서 고칠지 에이전트가 정하는 일(@mshr/project의 worktree-ask.ts)에서, 리드를 띄울 때마다 정하는 데 필요한 것을 알린다. 그 폴더의 사정은 그새 바뀐다. */
import { deriveState, listed, runGit, Store } from "@mshr/core";
import { canChoose, canPart, isInside, placeOfWork, placesOf, type Work } from "@mshr/project";
import type { Env } from "../../lib/env.js";
import { nameOf } from "../work/title.js";
import type { Record_ } from "./lead-file.js";
import { choosing } from "./prompts.js";

/** 이름까지 적는 파일의 수. */
const NAMED = 8;

/** 사용자가 커밋하지 않은 파일. */
async function unsaved(folder: string, env: Env): Promise<string[]> {
  const [changed, added] = await Promise.all([["diff", "--name-only", "-z", "HEAD"], ["ls-files", "-o", "--exclude-standard", "--directory", "-z"]].map((args) => runGit(folder, args, env).then(listed, () => [])));
  return [...changed!, ...added!];
}

const meets = (a: string[], b: string[]) => a.some((one) => b.some((other) => isInside(one, other) || isInside(other, one)));
/** 리드가 쉬어도 msh가 띄운 태스크는 따로 돈다. */
const runs = (work: Work) => {
  const { cwd, graph } = placeOfWork(work);
  return [...deriveState(new Store(cwd, graph || null).events()).nodes.values()].some(({ status }) => status === "running");
};

/** 정할 것이 없으면 undefined. others: 다른 작업들. running: 그 리드가 돌고 있는가. */
export async function whereToWork(record: Record_, others: Record_[], running: (other: Record_) => boolean, env: Env): Promise<string | undefined> {
  if (!canChoose(record) || record.makes) return undefined;
  const places = placesOf(record);
  const able = (await Promise.all(places.map(async (place) => ((await canPart(place, env)) ? [place] : [])))).flat();
  if (!able.length) return undefined;
  const files = [...new Set((await Promise.all(able.map((place) => unsaved(place, env)))).flat())];
  const busy = others.filter((other) => other.id !== record.id && meets(placesOf(other), places) && (running(other) || runs(other))).map((other) => nameOf(other, undefined));
  return choosing({ files: files.slice(0, NAMED), more: Math.max(0, files.length - NAMED), busy });
}
