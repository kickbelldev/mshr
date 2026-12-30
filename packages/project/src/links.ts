import { posix } from "node:path";

import { replaceFile } from "@mshr/core";
import { filesIn, isNote, moveFile, nameOf, placeIn, textIn } from "./context.js";

/**
 * 컨텍스트의 노트를 잇는 [[이름]]. 옵시디언과 같은 모양이라 그 폴더를 그대로 열 수 있다.
 * 어디에서 이 파일을 가리키는지는 적어 두지 않고 그때마다 노트를 읽어 찾는다: 에이전트가 파일을 바로 고쳐도 어긋날 것이 없다.
 */
export interface Link {
  /** 글에서의 자리: [[ 부터 ]] 까지 */
  start: number; end: number;
  /** 적힌 이름. 경로로 적었을 수도 있다. */
  target: string;
  /** 이름 뒤에 붙은 것: #제목, |보일 말 */
  rest: string;
  /** 화면에 보일 말 */
  label: string;
}

const LINK = /\[\[([^[\]|#\\\n]+)((?:#[^[\]|\\\n]*)?)((?:\\?\|[^[\]\n]*)?)\]\]/g;
/** 코드로 적은 것은 링크가 아니다. 자리가 밀리지 않게 같은 길이로 지운다. */
const uncoded = (text: string) => text.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[^]*?(?:^ {0,3}\2[`~]*[ \t]*$|$(?![^]))|(?<!`)(`+)(?!`)[^]*?(?<!`)\3(?!`)/gm, (code) => code.replace(/[^\n]/g, " "));

export function linksIn(text: string): Link[] {
  return [...uncoded(text).matchAll(LINK)].map((match) => {
    const [whole, target, heading, alias] = match as unknown as [string, string, string, string];
    return { start: match.index, end: match.index + whole.length, target: target.trim(), rest: heading + alias, label: alias.replace(/^\\?\|/, "").trim() || (target + heading).trim() };
  });
}

/** 맥은 한글 이름을 풀어서(NFD) 적기도 한다. */
const same = (text: string) => text.normalize("NFC").toLowerCase();

/** 이름이 가리키는 파일을 찾아 준다. 같은 이름이 여럿이면 얕은 곳의 것이다. 없으면 undefined. */
export function finder(paths: string[]): (target: string) => string | undefined {
  const near = [...paths].sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
  const byName = new Map<string, string>();
  const put = (name: string, path: string) => { if (!byName.has(same(name))) byName.set(same(name), path); };
  // 끝까지 적은 이름이 먼저다: "표.csv"라는 노트보다 표.csv.
  for (const path of near) put(path, path);
  for (const path of near) put(posix.basename(path), path);
  for (const path of near.filter(isNote)) put(path.replace(/\.[^./]+$/, ""), path);
  for (const path of near) put(nameOf(path), path);
  return (target) => byName.get(same(target.replace(/^\.?\//, "")));
}

/** path를 가리키는 곳. text: 그 링크가 있는 줄. */
export interface Backlink { path: string; line: string }

/** 이 파일을 가리키는 노트마다 한 줄씩. */
export function backlinksOf(dir: string, path: string): Backlink[] {
  const paths = filesIn(dir).map((file) => file.path);
  const find = finder(paths);
  return paths.filter((from) => from !== path && isNote(from)).flatMap((from) => {
    const text = textIn(dir, from) ?? "";
    const link = linksIn(text).find(({ target }) => find(target) === path);
    if (!link) return [];
    const start = text.lastIndexOf("\n", link.start - 1) + 1;
    const end = text.indexOf("\n", link.end);
    return [{ path: from, line: text.slice(start, end < 0 ? undefined : end).trim() }];
  });
}

/** 글이 가리키는 곳. path가 없으면 아직 없는 노트다. */
export function targetsOf(dir: string, text: string): { target: string; path?: string }[] {
  const find = finder(filesIn(dir).map((file) => file.path));
  return [...new Set(linksIn(text).map(({ target }) => target))].map((target) => {
    const path = find(target);
    return { target, ...(path ? { path } : {}) };
  });
}

/** 파일의 이름을 바꾸고, 그 파일을 가리키던 링크도 새 이름으로 고친다. 돌려주는 것은 고친 링크의 수. */
export function renameFile(dir: string, from: string, to: string): number {
  const before = filesIn(dir).map((file) => file.path);
  const was = finder(before);
  moveFile(dir, from, to);
  const now = finder(before.map((path) => (path === from ? to : path)));
  let changed = 0;
  for (const path of before.map((path) => (path === from ? to : path)).filter(isNote)) {
    const text = textIn(dir, path);
    if (text === undefined) continue;
    let [next, at] = ["", 0];
    for (const link of linksIn(text)) {
      const old = was(link.target);
      const meant = old === from ? to : old;
      // 옮긴 파일의 이름이 다른 파일을 가렸으면 그 링크도 경로로 고쳐 적는다.
      if (!old || (old !== from && now(link.target) === meant)) continue;
      const full = isNote(link.target) ? meant! : meant!.replace(/\.(md|markdown)$/i, "");
      const short = posix.basename(full);
      next += `${text.slice(at, link.start)}[[${link.target.includes("/") || now(short) !== meant ? full : short}${link.rest}]]`;
      at = link.end;
      changed++;
    }
    if (at) replaceFile(placeIn(dir, path), next + text.slice(at));
  }
  return changed;
}
