/**
 * 일이 끝났을 때 함께 받는, 프로젝트의 컨텍스트 폴더(@mshr/project의 context.ts)에서 바뀐 것.
 * 맡길 때와 끝났을 때의 폴더를 남겨 두고 견준다. 메모리도 그 안의 파일이라 따로 다루지 않는다.
 *
 * 폴더의 내용은 프로젝트마다 하나인 저장소(projects/<id>/history.git)에 담는다. 사용자의 폴더(context/)에는 아무것도 더하지 않는다.
 * 여러 일이 한 폴더를 함께 쓰므로, 겹쳐 돈 일이 있으면 누가 썼는지 아는 파일만 그 일의 것으로 보인다.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listed, readFileIn, runGit } from "@mshr/core";
import { isShown, nameOf, openContext, placeIn, projectFinder, isNote, linksIn, type Project, type Work } from "@mshr/project";
import { at, keptTree } from "../work/folders.js";
import { eventsOf } from "../lead/lead-file.js";
import { say } from "../../lib/words.js";

type Env = NodeJS.ProcessEnv;

/** 한 일이 폴더를 쓴 동안. dir: 그 폴더. base: 이 일이 없었다면 있었을 내용. end: 쉬고 있을 때의 내용. */
export interface Span {
  project: string;
  dir: string;
  base: string;
  end?: string;
  /** 마지막 차례의 시작과 끝 */
  from: number;
  until?: number;
  /** 그동안 같은 프로젝트의 다른 일도 돌았다. */
  shared?: true;
}

export const projectOf = (work: Work): Project | undefined => projectFinder()(work);

const historyOf = (dir: string) => join(dirname(dir), "history.git");
const envOf = (dir: string, env: Env) => at(historyOf(dir), dir, env);

/** 리드를 띄우기 전에. 하던 일이면 쉬는 동안 다른 사람이 고친 것은 이 일이 바꾼 것으로 보이지 않게 한다. */
export async function openSpan(project: Project, was: Span | undefined, env: Env): Promise<Span | undefined> {
  const dir = openContext(project);
  const now = await keptTree(historyOf(dir), dir, env, true);
  if (!now) return undefined;
  if (was?.project !== project.id) return { project: project.id, dir, base: now, from: Date.now() };
  const { end, until: _, ...rest } = was;
  return { ...rest, dir, base: end ? await without(dir, was.base, end, now, env).catch(() => now) : was.base, from: Date.now() };
}

/** 지금의 폴더에서 이 일이 바꾼 것만 뺀 내용. 그 뒤에 다른 사람이 또 고친 파일은 이제 그 사람의 것이다. */
async function without(dir: string, base: string, end: string, now: string, env: Env): Promise<string> {
  const git = envOf(dir, env);
  const names = async (from: string, to: string) => listed(await runGit(dir, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", from, to], git));
  const later = new Set(await names(end, now));
  const mine = (await names(base, end)).filter((path) => !later.has(path));
  if (!mine.length) return now;
  const had = new Map(listed(await runGit(dir, ["ls-tree", "-r", "-z", base], git)).map((line) => [line.slice(line.indexOf("\t") + 1), line]));
  const half = await mkdtemp(join(historyOf(dir), "index-"));
  try {
    const index = { ...git, GIT_INDEX_FILE: join(half, "index") };
    await runGit(dir, ["read-tree", now], index);
    await runGit(dir, ["update-index", "-z", "--index-info"], index, { input: mine.map((path) => `${had.get(path) ?? `0 ${"0".repeat(40)}\t${path}`}\0`).join("") });
    return (await runGit(dir, ["write-tree"], index)).trim();
  } finally {
    await rm(half, { recursive: true, force: true });
  }
}

/** 일이 쉬게 됐을 때. others: 같은 프로젝트의 다른 일들이 폴더를 쓴 동안. */
export async function closeSpan(id: string, span: Span, others: Span[], env: Env): Promise<Span | undefined> {
  const end = await keptTree(historyOf(span.dir), span.dir, env);
  if (!end) return undefined;
  // 앱을 닫아 둔 사이 끝났을 수 있다. 마지막으로 찍은 때가 끝난 때다.
  const until = statSync(eventsOf(id), { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
  const met = others.some((other) => other.project === span.project && other.from < until && (other.until ?? Infinity) > span.from);
  return { ...span, end, until, ...(met ? { shared: true } : {}) };
}

/** 컨텍스트에서 바뀐 파일 하나. text: 새로 적은 첫 줄. */
export interface Handed {
  path: string;
  name: string;
  how: "added" | "deleted" | "changed";
  text: string;
  /** given: 바뀐 대로 있다. back: 사용자가 되돌렸다. moved: 그 뒤에 또 바뀌어 되돌릴 수 없다. */
  state: "given" | "back" | "moved";
}

const NONE = "0".repeat(40);
interface Pair { path: string; old: string; now: string }

/** 바뀐 파일마다 전과 후의 내용. 이름이 바뀐 것은 없앤 것과 새로 만든 것이다. */
async function pairsOf(dir: string, base: string, now: string, env: Env): Promise<Pair[]> {
  const parts = listed(await runGit(dir, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", base, now], envOf(dir, env)));
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , old, next] = parts[i]!.split(" ") as [string, string, string, string];
    if (isShown(parts[i + 1]!)) pairs.push({ path: parts[i + 1]!, old, now: next });
  }
  return pairs;
}

/** 이 일이 도는 동안 폴더에서 바뀐 것의 전과 후 (Git blob의 이름). 아직 돌고 있으면 지금까지다. 누가 썼는지는 가리지 않는다. */
export async function changesIn({ dir, base, end }: Span, env: Env): Promise<{ path: string; was: string | null; now: string | null }[]> {
  const now = end ?? await keptTree(historyOf(dir), dir, env);
  const name = (blob: string) => (blob === NONE ? null : blob);
  return now ? (await pairsOf(dir, base, now, env)).map((pair) => ({ path: pair.path, was: name(pair.old), now: name(pair.now) })) : [];
}

/** 이 일이 폴더에서 바꾼 파일. wrote: 이 일의 에이전트가 썼다고 기록에 남은 파일의 절대 경로. */
export async function handedOf(span: Span, wrote: () => ReadonlySet<string>, env: Env): Promise<Handed[]> {
  const { dir, base, end, shared } = span;
  if (!end || base === end) return [];
  const mine = shared && wrote();
  const pairs = (await pairsOf(dir, base, end, env)).filter(({ path }) => !mine || mine.has(join(dir, path)));
  if (!pairs.length) return [];
  const today = await keptTree(historyOf(dir), dir, env);
  const since = new Map(today ? (await pairsOf(dir, end, today, env)).map(({ path, now }) => [path, now]) : []);
  const read = (tree: string, path: string) => readFileIn(dir, `${tree}:${path}`, envOf(dir, env)).catch(() => undefined);
  return Promise.all(pairs.map(async ({ path, old, now }) => {
    const [was, is] = await Promise.all([old === NONE ? undefined : read(base, path), now === NONE ? undefined : read(end, path)]);
    const later = since.get(path);
    return {
      path, name: nameOf(path), how: old === NONE ? "added" : now === NONE ? "deleted" : "changed",
      text: newLine(path, was, now === NONE ? was : is, now === NONE),
      state: later === undefined ? "given" : later === old ? "back" : "moved",
    } satisfies Handed;
  }));
}

/** 새로 적은 줄 가운데 첫째를, 서식을 걷고. 글이 아니면 없다. */
function newLine(path: string, was: Buffer | undefined, is: Buffer | undefined, whole: boolean): string {
  if (!is || is.includes(0) || is.length > 200_000) return "";
  const had = new Set(whole ? [] : was?.toString("utf8").split("\n").map((line) => line.trim()));
  // 노트의 이름을 다시 적은 제목은 알려 주는 것이 없다.
  const lines = is.toString("utf8").split("\n").map((line) => line.trim()).filter((line) => line && !had.has(line) && !/^(#|---|```|\|?[-:| ]+$)/.test(line));
  return isNote(path) ? plainly(lines[0] ?? "") : (lines[0] ?? "").slice(0, 200);
}

/** 한 줄로 보일 때: [[링크]]는 보일 말만, 목록과 강조의 표시는 뺀다. */
export function plainly(line: string): string {
  let [text, done] = ["", 0];
  for (const link of linksIn(line)) {
    text += line.slice(done, link.start) + link.label;
    done = link.end;
  }
  return (text + line.slice(done)).replace(/^(?:[-*+]|\d+[.)]|>)\s+(?:\[[ x]\]\s+)?/i, "").replace(/\*\*|`/g, "").trim().slice(0, 200);
}

/** 바뀐 파일 하나를 전으로 되돌리거나, 되돌린 것을 다시 넣는다. 그새 또 바뀌었으면 건드리지 않는다. */
export async function swapFile({ dir, base, end }: Span, path: string, env: Env): Promise<void> {
  const pair = end && (await pairsOf(dir, base, end, env)).find((one) => one.path === path);
  const today = pair && await keptTree(historyOf(dir), dir, env);
  if (!pair || !today) throw new Error(say("This file could not be read."));
  const later = (await pairsOf(dir, end, today, env)).find((one) => one.path === path);
  if (later && later.now !== pair.old) throw new Error(say("{name} changed again after this work, so it was left as it is.", { name: nameOf(path) }));
  const [to, tree] = later ? [pair.now, end] : [pair.old, base];
  const place = placeIn(dir, path);
  if (to === NONE) return rmSync(place, { force: true });
  const data = await readFileIn(dir, `${tree}:${path}`, envOf(dir, env));
  mkdirSync(dirname(place), { recursive: true });
  writeFileSync(place, data);
}

/** 파일의 지금 내용이 이 일이 남긴 그대로인가. 화면이 어느 일이 고쳤는지 말할 때 쓴다. */
export async function leftBy({ dir, base, end, shared }: Span, path: string, env: Env): Promise<boolean> {
  if (!end || shared) return false;
  const pair = (await pairsOf(dir, base, end, env).catch(() => [])).find((one) => one.path === path);
  if (!pair || pair.now === NONE) return false;
  const now = await runGit(dir, ["hash-object", "--", path], envOf(dir, env)).catch(() => "");
  return now.trim() === pair.now;
}
