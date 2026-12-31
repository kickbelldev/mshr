/**
 * 결과 탭에 보이는 것. 코드는 전과 후를 나란히 보고(changes.ts), 글과 표와 그림은 다 된 모습 그대로 본다.
 * 여기서 정하는 것은 두 가지다: 무엇을 먼저 보일지(sortOut)와, 고른 파일을 어떻게 그릴지(pageOf).
 */
import { dirname } from "node:path";
import { readFileIn } from "@mshr/core";
import { relinked } from "../../lib/blocks.js";
import type { Kind } from "../../lib/kinds.js";
import { fixed } from "../../lib/links.js";
import { drawn, pictureOf, type Page, type Spot } from "../../lib/page.js";
import { say } from "../../lib/words.js";
import type { Changes, Compared, Shown, Source } from "./changes.js";

const ORDER: Kind[] = ["doc", "table", "image", "file", "code"];

/** 일이 어떻게 됐는가. */
export interface Told {
  /** 태스크마다 고친 파일의 절대 경로 */
  wrote: ReadonlyMap<string, ReadonlySet<string>>;
  /** 태스크마다 먼저 끝나야 하는 태스크 */
  needs: ReadonlyMap<string, readonly string[]>;
  /** 리드가 차례마다 마지막으로 한 말 */
  said?: string;
  /** 저장소가 아닌 폴더의 일이다. */
  plain: boolean;
}

/**
 * 결과를 볼 차례로 놓는다: 리드가 보고에서 부른 것, 나머지 결과, 중간 자료, 코드.
 * 중간 자료는 쓴 태스크를 이어받은 태스크가 또 결과를 남긴 것이다. 조사한 메모로 보고서를 썼으면 메모가 그렇다.
 * 리드가 보고에서 이름을 불렀으면 사용자가 볼 것이므로 중간 자료가 아니다.
 */
export function sortOut(changes: Changes, { wrote, needs, said = "", plain }: Told): Changes {
  const called = (file: Shown) => {
    const at = said.indexOf(file.name);
    return at < 0 ? Infinity : at;
  };
  const results = changes.files.filter((file) => file.kind !== "code");
  const makers = (file: Shown) => [...wrote].filter(([, paths]) => paths.has(file.at)).map(([id]) => id);
  const making = new Map(results.map((file) => [file, makers(file)]));
  const before = (id: string, seen = new Set<string>()): Set<string> => {
    for (const need of needs.get(id) ?? []) if (seen.size !== seen.add(need).size) before(need, seen);
    return seen;
  };
  const above = new Map([...wrote.keys()].map((id) => [id, before(id)]));
  const used = (file: Shown) => {
    const mine = making.get(file)!;
    return mine.length > 0 && called(file) === Infinity && results.some((other) => other !== file && other.how !== "deleted" && making.get(other)!.some((id) => !mine.includes(id) && mine.every((one) => above.get(id)!.has(one))));
  };
  const rank = (file: Shown) => (file.kind === "code" ? 3 : file.how === "deleted" ? 1 : file.step ? 2 : 0);
  const files = changes.files.map((file): Shown => (file.kind !== "code" && used(file) ? { ...file, step: true } : file))
    .map((file, i) => ({ file, i }))
    .sort((a, b) => rank(a.file) - rank(b.file) || (a.file.kind === "code" ? 0 : compare(called(a.file), called(b.file)) || ORDER.indexOf(a.file.kind) - ORDER.indexOf(b.file.kind)) || a.i - b.i)
    .map(({ file }) => file);
  // 저장소의 일이면 코드를 보러 온 것이다. 고친 것이 글뿐이면 글을 보인다.
  const first = files.find((file) => file.kind !== "code");
  return { ...changes, files, ...(first && (plain || !files.some((file) => file.kind === "code")) ? { first: first.path } : {}) };
}
/** Infinity끼리 빼면 숫자가 아니게 된다. */
const compare = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

/** 나란히 보일 그림의 수 */
const PICTURES = 24;

/** 지운 파일은 지우기 전의 것을 본다. */
const treeOf = ({ base, now, file }: Source) => (file.how === "deleted" ? base : now);
const spotOf = (source: Source): Spot => ({ path: source.file.path, read: (path) => readFileIn(source.top, `${treeOf(source)}:${path}`, source.env) });
export async function pageOf(path: string, { changes, sources }: Pick<Compared, "changes" | "sources">): Promise<Page | undefined> {
  const [file, source] = [changes.files.find((file) => file.path === path), sources.get(path)];
  if (!file || !source || file.kind === "code") return undefined;
  const page = { path, kind: file.kind };
  try {
    if (file.kind === "image") {
      const near = changes.files.filter((other) => other === file || (other.kind === "image" && other.dir === file.dir && !!other.step === !!file.step && other.how !== "deleted")).slice(0, PICTURES);
      const pictures = await Promise.all((near.includes(file) ? near : [file]).map(async (one) => {
        const picture = await pictureOf(spotOf(sources.get(one.path)!));
        return picture ? [{ ...picture, path: one.path, name: one.name }] : [];
      }));
      return pictures.some((some) => some[0]?.path === path) ? { ...page, pictures: pictures.flat() } : { ...page, note: say("This picture could not be shown here.") };
    }
    const { blocks, ...rest } = await drawn(page, spotOf(source));
    return blocks ? { ...rest, blocks: relinked(blocks, (href) => ({ file: fixed(href, dirname(file.at)) })) } : rest;
  } catch {
    return { ...page, note: say("This file could not be read.") };
  }
}
