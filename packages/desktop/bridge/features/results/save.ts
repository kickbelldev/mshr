/** 폴더 없이 맡긴 일의 결과를 사용자가 고른 폴더에 꺼내 놓는다. 있던 파일은 덮어쓰지 않는다. */
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, parse, posix } from "node:path";
import { picturesIn } from "../../lib/blocks.js";
import type { Shown } from "./changes.js";
import { say } from "../../lib/words.js";

/** 파일 이름으로 쓸 수 있게. 맥과 윈도에서 모두 읽히는 글자만 남긴다. */
export const plainName = (title: string) => [...title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ")].slice(0, 60).join("").replace(/^[.\s]+|[.\s]+$/g, "") || say("Results");

/** 아직 없는 이름. */
function free(dir: string, base: string): string {
  const { name, ext } = parse(base);
  let to: string;
  for (let n = 1; existsSync(to = join(dir, n > 1 ? `${name} ${n}${ext}` : base)); n++);
  return to;
}

/** 저장할 파일들. all이 아니면 최종 결과와, 그 글에 든 그림만. */
export function chosen(files: readonly Shown[], all: boolean): Shown[] {
  const there = files.filter((file) => file.how !== "deleted" && lstatSync(file.at, { throwIfNoEntry: false })?.isFile());
  if (all) return there;
  const used = new Set(there.filter((file) => file.kind === "doc" && !file.step).flatMap((file) => picturesIn(readFileSync(file.at, "utf8")).flatMap((href) => {
    try {
      return [posix.normalize(posix.join(file.dir, decodeURIComponent(href)))];
    } catch {
      return [];
    }
  })));
  return there.filter((file) => !file.step || used.has(file.path));
}

/** 하나면 그대로, 여럿이면 일의 이름으로 만든 폴더에 담는다. 돌려주는 것은 저장한 자리. */
export async function keepResults(title: string, files: readonly Shown[], to: string, all: boolean): Promise<string> {
  const picked = chosen(files, all);
  if (!picked.length) throw new Error(say("There is nothing to save yet."));
  if (!statSync(to, { throwIfNoEntry: false })?.isDirectory()) throw new Error(say("This folder is no longer there."));
  // 링크를 따라가 다른 파일을 담지 않는다. 결과는 앱이 견준 보통 파일뿐이다.
  const copy = (from: string, to: string) => copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  if (picked.length === 1) {
    const place = free(to, picked[0]!.name);
    copy(picked[0]!.at, place);
    return place;
  }
  const place = free(to, plainName(title));
  for (const file of picked) {
    const one = join(place, file.path);
    mkdirSync(dirname(one), { recursive: true });
    copy(file.at, one);
  }
  return place;
}
