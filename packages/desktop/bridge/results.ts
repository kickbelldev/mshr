/**
 * 결과 탭에 보이는 것. 코드는 전과 후를 나란히 보고(changes.ts), 글과 표와 그림은 다 된 모습 그대로 본다.
 * 여기서 정하는 것은 두 가지다: 무엇을 먼저 보일지(sortOut)와, 고른 파일을 어떻게 그릴지(pageOf).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { readFileIn } from "@mshr/core";
import { blocksOf, picturesIn, plain, type Block, type Picture } from "./blocks.js";
import type { Changes, Compared, Shown, Source } from "./changes.js";
import { endOf, kindOf, type Kind } from "./kinds.js";
import { sizeOf } from "./pictures.js";
import { rowsOf } from "./tables.js";
import { say } from "./words.js";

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

/** 고른 파일 하나를 그릴 것. 종류마다 하나만 있다. */
export interface Page {
  path: string;
  kind: Kind;
  /** doc */
  blocks?: Block[];
  /** table: 첫 줄은 제목이다. */
  rows?: string[][];
  /** image: 같은 자리에 있는 그림을 함께 보인다. */
  pictures?: (Picture & { path: string; name: string })[];
  /** file */
  bytes?: number;
  /** 다 보이지 않거나 읽지 못한 까닭 */
  note?: string;
}

/** 이보다 긴 글과 표는 앞부분만 보인다. */
const TEXT = 400_000;
const ROWS = 5000;
/** 나란히 보일 그림의 수 */
const PICTURES = 24;

/** 그림은 앱이 파일로 읽는다. 내용으로 이름을 지어, 고치면 다른 그림이 된다. */
class Shelf {
  private dir?: string;
  put(data: Buffer, end: string): string {
    if (!this.dir) {
      this.dir = mkdtempSync(join(tmpdir(), "mshr-results-"));
      process.once("exit", () => this.clear());
    }
    const file = join(this.dir, `${createHash("sha256").update(data).digest("hex").slice(0, 32)}.${end}`);
    if (!existsSync(file)) writeFileSync(file, data, { mode: 0o600 });
    return file;
  }
  clear() {
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = undefined;
  }
}
const shelf = new Shelf();

/** 지운 파일은 지우기 전의 것을 본다. */
const treeOf = ({ base, now, file }: Source) => (file.how === "deleted" ? base : now);
const spotOf = (source: Source): Spot => ({ path: source.file.path, read: (path) => readFileIn(source.top, `${treeOf(source)}:${path}`, source.env) });
/** 파일 하나를 읽을 자리. path: 거기서의 경로. 글에 넣은 그림도 거기서 읽는다. */
export interface Spot { path: string; read: (path: string) => Promise<Buffer> }

/** 한글 윈도의 표 프로그램은 UTF-8이 아닌 글자로 저장한다. */
function textOf(data: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("euc-kr").decode(data);
  }
}

export async function pictureOf({ path: own, read }: Spot, path = own): Promise<Picture | undefined> {
  const data = await read(path).catch(() => undefined);
  const size = data && sizeOf(data);
  return size && { file: shelf.put(data, endOf(path)), width: size[0], height: size[1] };
}

/** 글에 적힌 그림 가운데 함께 있는 것만. 웹의 그림은 받아 오지 않는다. */
async function picturesFor(text: string, spot: Spot): Promise<Map<string, Picture>> {
  const found = await Promise.all(picturesIn(text).map(async (href) => {
    if (/^[a-z][a-z\d+.-]*:|^\/|^#/i.test(href)) return [];
    let path: string;
    try {
      path = posix.normalize(posix.join(posix.dirname(spot.path), decodeURIComponent(href)));
    } catch {
      return [];
    }
    if (path.startsWith("../") || kindOf(path, false) !== "image") return [];
    const picture = await pictureOf(spot, path);
    return picture ? [[href, picture] as const] : [];
  }));
  return new Map(found.flat());
}

/** 문단마다 나눈, 서식이 없는 글. */
const plainly = (text: string): Block[] => text.split(/\n\s*\n/).filter((part) => part.trim()).map((part) => ({ kind: "text", runs: [{ text: part.replace(/^\n+|\s+$/g, "") }] }));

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
    return await drawn(page, spotOf(source));
  } catch {
    return { ...page, note: say("This file could not be read.") };
  }
}

/** 그림 말고 파일 하나를 그릴 것. linked: 글을 읽기 전에 노트의 링크를 푼다. */
export async function drawn(page: Page, spot: Spot, linked = (text: string) => text): Promise<Page> {
  const { path, kind } = page;
  const data = await spot.read(spot.path);
  if (kind === "file") return { ...page, bytes: data.length };
  const whole = textOf(data).replace(/\r\n/g, "\n");
  const long = whole.length > TEXT;
  const text = long ? whole.slice(0, TEXT) : whole;
  const cut = say("This file is very long. Only the beginning is shown.");
  if (kind === "table") {
    const rows = rowsOf(text, endOf(path) === "tsv");
    return { ...page, rows: rows.slice(0, ROWS), ...(long || rows.length > ROWS ? { note: cut } : rows.length ? {} : { note: say("The file is empty.") }) };
  }
  const note = long ? { note: cut } : text.trim() ? {} : { note: say("The file is empty.") };
  if (kind === "code") return { ...page, blocks: plain(text), ...note };
  if (endOf(path) === "txt") return { ...page, blocks: plainly(text), ...note };
  // 맨 앞의 설정(front matter)은 글이 아니다.
  const written = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  return { ...page, blocks: blocksOf(linked(written), await picturesFor(written, spot)), ...note };
}

