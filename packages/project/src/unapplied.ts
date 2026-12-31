import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { replaceFile } from "@mshr/core";
import { placeIn } from "./context.js";
import { readWork, type Work } from "./works.js";

/**
 * 컨텍스트에는 바로 적었지만, 거기에 맞는 코드는 아직 사용자의 폴더에 없는 것 (<프로젝트의 폴더>/unapplied.json).
 * worktree에서 고치는 일도 컨텍스트는 모두가 함께 쓰는 그 폴더에 적는다. 그래서 반영하기 전, 겹쳐서 반영하지 못했을 때, 반영하지 않기로 했을 때는
 * 노트가 코드보다 앞서간다. 노트를 숨기거나 되돌리지 않고, 어느 것이 그런지를 다음 에이전트와 사용자에게 알린다.
 * 작업을 지워도 노트는 남으므로 작업이 아니라 프로젝트의 폴더에 적는다. 노트의 내용은 여기에 없다.
 */
interface Change {
  path: string;
  /** 바꾸기 전과 바꾼 뒤의 내용 (Git blob의 이름). 없던 것이거나 없앴으면 null. */
  was: string | null;
  now: string | null;
  /** 이 내용에 맞는 코드가 사용자의 폴더에 들어갔다. 더 시킨 뒤에도 다시 앞서간 것으로 보지 않게 남겨 둔다. */
  in?: true;
}
/** title: 작업을 지운 뒤에도 부를 이름. upTo: 작업이 쉬게 됐을 때의 어디까지 적었는가. 도는 동안 적은 것이면 없다. */
type Ledger = Record<string, { title: string; upTo?: string; files: Change[] }>;

const fileOf = (project: { dir: string }) => join(project.dir, "unapplied.json");
function read(project: { dir: string }): Ledger {
  try {
    return JSON.parse(readFileSync(fileOf(project), "utf8")) as Ledger;
  } catch {
    return {};
  }
}
const write = (project: { dir: string }, ledger: Ledger) => replaceFile(fileOf(project), JSON.stringify(ledger, null, 1) + "\n");

/** 지금 그 자리의 내용. like: 견줄 이름. 저장소마다 해시가 다를 수 있다. */
function contentOf(dir: string, path: string, like: string | null): string | null {
  try {
    const data = readFileSync(placeIn(dir, path));
    return createHash(like?.length === 64 ? "sha256" : "sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
  } catch {
    return null;
  }
}

/** 이 작업이 컨텍스트에서 바꾼 파일 모두를 적는다. 전에 들어간 것이 그대로면 들어간 채로 두고, 그 뒤에 또 바꾼 것만 새로 앞서간다. */
export function noteChanges(project: { dir: string }, work: Pick<Work, "id" | "title" | "text">, changes: Omit<Change, "in">[], upTo?: string): void {
  const ledger = read(project);
  const before = new Map(ledger[work.id]?.files.map((file) => [file.path, file]));
  const files = changes.map(({ path, was, now }): Change => {
    const had = before.get(path);
    return !had?.in ? { path, was, now } : had.now === now ? had : { path, was: had.now, now };
  });
  write(project, { ...ledger, [work.id]: { title: (work.title || work.text.trim().split("\n")[0]!).slice(0, 80), ...(upTo ? { upTo } : {}), files } });
}

/** 이 작업의 코드가 사용자의 폴더에 모두 들어갔다. */
export function noteApplied(project: { dir: string }, id: string): void {
  const ledger = read(project);
  const noted = ledger[id];
  if (noted?.files.some((file) => !file.in)) write(project, { ...ledger, [id]: { ...noted, files: noted.files.map((file) => ({ ...file, in: true })) } });
}

/** 적어 둔 작업들. waits: 들어갔는지 아직 모르는 것이 있다. */
export const notedWorks = (project: { dir: string }): Map<string, { upTo?: string; waits: boolean }> =>
  new Map(Object.entries(read(project)).map(([id, { upTo, files }]) => [id, { upTo, waits: files.some((file) => !file.in) }]));

/** gone: 지운 작업이라, 그 코드는 이제 들어오지 않는다. */
export interface Unapplied { id: string; title: string; gone: boolean; files: { path: string; deleted: boolean }[] }

/**
 * 코드보다 앞서간 노트. 되돌린 것은 뺀다. 그 뒤에 다른 일이 이어 고친 것은 앞서 적은 것이 그 안에 남아 있을 수 있어 넣는다.
 * 지운 작업의 것은 누가 한 번이라도 고쳤으면 바로잡은 것으로 본다.
 */
export function unappliedIn(project: { dir: string }, dir: string): Unapplied[] {
  return Object.entries(read(project)).flatMap(([id, { title, files }]) => {
    const gone = !readWork(id);
    const left = files.filter((file) => {
      if (file.in) return false;
      const now = contentOf(dir, file.path, file.now ?? file.was);
      return gone ? now === file.now : now !== file.was;
    });
    return left.length ? [{ id, title, gone, files: left.map(({ path, now }) => ({ path, deleted: now === null })) }] : [];
  });
}

/** 지운 작업 가운데 더 알릴 것이 없는 것을 뺀다. */
export function tidyUnapplied(project: { dir: string }, dir: string): void {
  const [ledger, left] = [read(project), new Set(unappliedIn(project, dir).map(({ id }) => id))];
  const kept = Object.entries(ledger).filter(([id]) => left.has(id) || readWork(id));
  if (kept.length < Object.keys(ledger).length) write(project, Object.fromEntries(kept));
}

/** 한 번에 알리는 파일 수. */
const TOLD = 40;

/** 에이전트에게 하는 말. self: 이 말을 듣는 에이전트의 작업. 제 것은 제가 안다. 알릴 것이 없으면 비었다. */
export function unappliedBrief(project: { dir: string }, dir: string, self?: string): string[] {
  const works = unappliedIn(project, dir).filter(({ id }) => id !== self);
  if (!works.length) return [];
  const lines = works.flatMap(({ title, gone, files }) => files.map(({ path, deleted }) => `  - ${path}: ${deleted ? "deleted" : "changed"} by ${JSON.stringify(title)}${gone ? " (that work was removed, so its code is not coming)" : ""}`));
  return [
    `- Some files in this folder are ahead of the code. Other work changed them, but its code is not in the user's folders: it may still be going on, wait for the user, or never be applied. Where one of them says how the code works, go by the code instead, and do not change the code to match the note unless the user asks for that. What it says the user decided still stands.${works.some(({ gone }) => gone) ? " If the work was removed and the code shows that its note is wrong, correct the note." : ""} They are:`,
    ...lines.slice(0, TOLD),
    ...(lines.length > TOLD ? [`  - (and ${lines.length - TOLD} more)`] : []),
  ];
}
