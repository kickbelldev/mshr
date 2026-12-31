/** 파일 하나를 앱이 그릴 모양으로: 글은 문단, 표는 칸, 그림은 앱이 읽을 파일. 결과와 컨텍스트의 노트를 같은 모양으로 보인다. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { blocksOf, picturesIn, plain, plainRuns, wholeLink, type Block, type Picture } from "./blocks.js";
import { endOf, kindOf, type Kind } from "./kinds.js";
import { sizeOf } from "./pictures.js";
import { rowsOf } from "./tables.js";
import { say } from "./words.js";

/** 고른 파일 하나를 그릴 것. 종류마다 하나만 있다. */
export interface Page {
  path: string;
  kind: Kind;
  /** doc */
  blocks?: Block[];
  /** table: 첫 줄은 제목이다. */
  rows?: string[][];
  /** 웹 주소가 적힌 칸. 줄과 자리의 차례대로 있다. */
  links?: { row: number; column: number; to: string }[];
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
const plainly = (text: string): Block[] => text.split(/\n\s*\n/).filter((part) => part.trim()).map((part) => ({ kind: "text", runs: plainRuns(part.replace(/^\n+|\s+$/g, "")) }));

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
    const links = rows.slice(0, ROWS).flatMap((cells, row) => cells.flatMap((cell, column) => {
      const to = wholeLink(cell);
      return to ? [{ row, column, to }] : [];
    }));
    return { ...page, rows: rows.slice(0, ROWS), ...(links.length ? { links } : {}), ...(long || rows.length > ROWS ? { note: cut } : rows.length ? {} : { note: say("The file is empty.") }) };
  }
  const note = long ? { note: cut } : text.trim() ? {} : { note: say("The file is empty.") };
  if (kind === "code") return { ...page, blocks: plain(text), ...note };
  if (endOf(path) === "txt") return { ...page, blocks: plainly(text), ...note };
  // 맨 앞의 설정(front matter)은 글이 아니다.
  const written = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  return { ...page, blocks: blocksOf(linked(written), await picturesFor(written, spot)), ...note };
}
