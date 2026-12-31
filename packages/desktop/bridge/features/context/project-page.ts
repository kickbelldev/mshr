/** 프로젝트 화면: 컨텍스트 폴더의 파일들과, 고른 파일 하나, 그리고 그 파일로 이어진 곳. */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { addFiles, backlinksOf, badName, filesIn, finder, foldersIn, isNote, linksIn, MEMORY, nameOf, placeIn, renameFile, RULES, searchContext, textIn, writeText } from "@mshr/project";
import { ago } from "../../../../ui/app/runs.js";
import { blocksOf, relinked, type Run } from "../../lib/blocks.js";
import { kindOf, type Kind } from "../../lib/kinds.js";
import { pathsOf, samePath } from "../../lib/links.js";
import { drawn, pictureOf, type Page } from "../../lib/page.js";
import { say } from "../../lib/words.js";

export interface Filed { path: string; name: string; kind: Kind }
/** folders: 비어 있는 것까지 모든 폴더. */
export interface Folder { project: string; files: Filed[]; folders: string[] }

/** 규칙은 다른 노트와 달리 파일 이름 그대로 부른다. */
const called = (path: string) => (path === RULES ? RULES : nameOf(path));
const filed = (path: string): Filed => ({ path, name: called(path), kind: kindOf(path, true) });

/** 규칙이 맨 위이고, 폴더는 앱이 이 순서대로 묶는다. */
export function folderOf(project: string, dir: string): Folder {
  const files = filesIn(dir).map(({ path }) => filed(path));
  return { project, files: [...files.filter(({ path }) => path === RULES), ...files.filter(({ path }) => path !== RULES)], folders: foldersIn(dir) };
}

export interface Note {
  project: string;
  /** 고친 것을 저장할 때 견줄, 읽은 그대로의 글. 여기서 고칠 수 없는 파일이면 null. */
  text: string | null;
  page: Page;
  kind: Kind;
  name: string;
  /** 언제 고쳤나. work: 어느 일이 고쳤는지 알면 그 이름. */
  when: string;
  work: string | null;
  /** 모든 에이전트가 시작할 때 읽는 파일이다. */
  rules: boolean;
  /** 여기로 이어진 파일마다, 그 링크가 있는 줄 */
  back: (Filed & { line: Run[] })[];
}

const LINK = "mshr-note:";
/** [[이름]]을 보통 링크로 바꾼다. 주소는 blocks.ts의 Run.note가 된다. */
export function linked(text: string, find: (target: string) => string | undefined): string {
  let [out, done] = ["", 0];
  for (const { start, end, target, label } of linksIn(text)) {
    const path = find(target);
    out += `${text.slice(done, start)}[${label.replace(/[!-/:-@[-`{-~]/g, "\\$&")}](${LINK}${path ? "" : "?"}${encodeURIComponent(path ?? target).replace(/[()]/g, (one) => `%${one.charCodeAt(0).toString(16)}`)})`;
    done = end;
  }
  return out + text.slice(done);
}

/** 앱이 읽어 화면에 옮길 가장 큰 파일. */
const LARGE = 64 << 20;

export async function noteOf(project: string, dir: string, path: string, work: () => Promise<string | null>): Promise<Note | undefined> {
  const all = filesIn(dir);
  const file = all.find((one) => one.path === path);
  if (!file) return undefined;
  const kind = kindOf(path, true);
  const [byName, folders] = [finder(all.map((one) => one.path)), foldersIn(dir)];
  // 폴더의 이름을 적었으면 그 폴더다.
  const find = (target: string) => byName(target) ?? folders.find((folder) => [folder, posix.basename(folder)].some((name) => name.normalize("NFC") === target.normalize("NFC")));
  // 보통 링크도 이 폴더의 것을 가리키면 [[이름]]처럼 그리로 간다.
  const here = (file: string) => {
    const paths = pathsOf(file, dirname(join(dir, path)));
    const to = [...all.map((one) => one.path), ...folders].find((one) => paths.some((at) => samePath(at, join(dir, one))));
    return to ? { note: to } : {};
  };
  const spot = { path, read: async (path: string) => {
    if ((all.find((one) => one.path === path)?.size ?? Infinity) > LARGE) throw new Error("too large");
    return readFile(placeIn(dir, path));
  } };
  const [picture, by] = [kind === "image" ? await pictureOf(spot) : undefined, await work()];
  const page: Page = kind === "image"
    ? { path, kind, ...(picture ? { pictures: [{ ...picture, path, name: nameOf(path) }] } : { note: say("This picture could not be shown here.") }) }
    : await drawn({ path, kind }, spot, (text) => (isNote(path) ? linked(text, find) : text)).catch(() => ({ path, kind, note: say("This file could not be read.") }));
  if (page.blocks) page.blocks = relinked(page.blocks, here);
  const text = kind === "image" || kind === "file" ? undefined : textIn(dir, path);
  return {
    project, page, kind, text: text ?? null, name: called(path), rules: path === RULES, when: ago(new Date(file.at).toISOString(), Date.now()), work: by,
    back: backlinksOf(dir, path).map((back) => ({ ...filed(back.path), line: relinked(blocksOf(linked(back.line, find)), () => ({}))[0]?.runs ?? [] })),
  };
}

export interface Found { text: string; hits: (Filed & { line?: string })[] }
/** 한 번에 보일 것 */
const HITS = 60;
export const foundIn = (dir: string, text: string): Found => ({ text, hits: searchContext(dir, text).slice(0, HITS).map(({ path, line }) => ({ ...filed(path), ...(line ? { line: excerpt(line, text) } : {}) })) });
/** 좁은 목록의 한 줄에 찾은 말이 보이게 줄인다. */
const LEAD = 10;
function excerpt(line: string, text: string): string {
  let plain = line.replace(/^(?:[-*+>]|#+|\d+[.)])\s+/, "");
  for (const { start, end, label } of linksIn(plain).reverse()) plain = plain.slice(0, start) + label + plain.slice(end);
  const at = plain.toLowerCase().indexOf(text.trim().toLowerCase());
  const from = at > LEAD ? plain.indexOf(" ", at - LEAD) + 1 : 0;
  return `${from > 0 && from <= at ? "…" : ""}${plain.slice(from > at ? 0 : from).slice(0, 200)}`;
}

/** 사용자가 쓴 글. path가 null이면 새 노트다. was: 고치기 시작할 때의 글. */
export interface Jot { path: string | null; name: string; text: string; was: string | null }
/** now: 그새 에이전트가 고쳤으면 지금의 글. 사용자가 알고 다시 저장하면 이것과 견준다. */
export type Jotted = { ok: true; path: string } | { ok: false; note: string; now?: string };

export function jot(dir: string, { path, name: given, text: typed, was }: Jot): Jotted {
  // 규칙은 이 이름이어야 에이전트가 받는다.
  const name = path === RULES ? nameOf(RULES) : given.trim();
  if (badName(name)) return { ok: false, note: name ? say("A name cannot start with a dot or have any of these: {signs}", { signs: `\\ / : * ? " < > | # ^ [ ]` }) : say("Give the note a name first.") };
  const to = path === null ? posix.join(MEMORY, `${name}.md`) : posix.join(posix.dirname(path), isNote(path) ? name + posix.extname(path) : name);
  const taken = to !== path && to.toLowerCase() !== path?.toLowerCase() && existsSync(placeIn(dir, to));
  if (taken) return { ok: false, note: say("There is already a file named {name}.", { name }) };
  const at = path ?? to;
  // 끝에 남은 빈 줄은 뜻 없이 바뀐 것으로 보이므로 뺀다.
  const text = isNote(at) && typed.trim() ? `${typed.trimEnd()}\n` : typed;
  if (!writeText(dir, at, text, was)) {
    const now = textIn(dir, at);
    if (now === undefined) return { ok: false, note: say("This file is no longer there. Copy what you need, then cancel.") };
    return { ok: false, now, note: say("An agent changed this while you were editing. Save again to replace what it wrote, or cancel to read it first.") };
  }
  if (to !== at) {
    // 이름을 그대로 적은 제목도 함께 바꾼다.
    const title = `# ${nameOf(at)}`;
    if (isNote(at) && (text === title || text.startsWith(`${title}\n`))) writeText(dir, at, `# ${name}${text.slice(title.length)}`, text);
    renameFile(dir, at, to);
  }
  return { ok: true, path: to };
}

/** 끌어다 놓은 파일을 넣는다. 돌려주는 것은 보여 줄 파일. */
export function drop(dir: string, from: string[], under: string): string | undefined {
  const put = addFiles(dir, from, under);
  return filesIn(dir).find(({ path }) => put.some((one) => path === one || path.startsWith(`${one}/`)))?.path;
}
