/** 에이전트와 사용자가 쓴 글을 앱이 그릴 문단으로 옮긴다. 해석은 지도 화면과 같은 것을 쓴다 (packages/ui/src/markdown.ts). */
import type { Token, Tokens } from "marked";
import { childrenOf, isRemote, parseMarkdown, urlAt } from "../../../ui/src/markdown.js";

/** link: 웹 주소. file: 이 컴퓨터의 파일로 가는 주소를 적힌 그대로(links.ts). note: 컨텍스트의 이 파일로 이어진다. missing: 아직 없는 노트의 이름이다. */
export interface Run { text: string; bold?: boolean; code?: boolean; link?: string; file?: string; note?: string; missing?: true }
/** 노트의 링크가 잠시 갖는 주소 (project-page.ts의 linked). */
const NOTE = /^mshr-note:(\??)(.*)$/;
/** 한글이 든 주소를 그대로는 열지 못하는 곳이 있다. */
const webAt = (href: string): Pick<Run, "link"> => (URL.canParse(href) ? { link: new URL(href).href } : {});
/** 웹도 파일도 아닌 주소와, 같은 글 안의 자리. */
const isElsewhere = (href: string) => !href || /^(?:#|\?|\/\/|(?!file:)[a-z][a-z\d+-]*:(?!\d))/i.test(href);
function leadsTo(href: string): Partial<Run> {
  const [, missing, path] = NOTE.exec(href) ?? [];
  if (path === undefined) return isRemote(href) ? webAt(href) : isElsewhere(href) ? {} : { file: href };
  try {
    return { note: decodeURIComponent(path), ...(missing ? { missing: true } : {}) };
  } catch {
    return {};
  }
}
/** 그림 파일과 그 크기. file: 앱이 읽을 절대 경로. */
export interface Picture { file: string; width: number; height: number }
/** depth: 목록에서 들어간 만큼, 제목이면 그 단계(1부터). rows: 표의 줄마다의 칸. 첫 줄은 제목이다. */
export interface Block { kind: "text" | "heading" | "item" | "quote" | "code" | "table" | "image" | "rule"; runs: Run[]; depth?: number; mark?: string; rows?: Run[][][]; picture?: Picture }

export const plain = (text: string): Block[] => [{ kind: "code", runs: [{ text }] }];

/** 서식 없이 웹 주소만 누를 수 있는 글. */
export function plainRuns(text: string): Run[] {
  const runs: Run[] = [];
  let done = 0;
  for (const { index } of text.matchAll(/https?:\/\//gi)) {
    const url = index < done ? undefined : urlAt(text.slice(index));
    if (!url) continue;
    if (index > done) runs.push({ text: text.slice(done, index) });
    runs.push({ text: url, ...webAt(url) });
    done = index + url.length;
  }
  return done < text.length || !runs.length ? [...runs, { text: text.slice(done) }] : runs;
}
/** 글 전체가 웹 주소 하나면 그 주소. */
export function wholeLink(text: string): string | undefined {
  const url = text.trim();
  return url && !/\s/.test(url) && isRemote(url) ? webAt(url).link : undefined;
}

/** 파일로 가는 링크를 to가 정한 것으로 바꾼다. 빈 것을 돌려주면 그냥 글이 된다. */
export function relinked(blocks: Block[], to: (file: string) => Partial<Run>): Block[] {
  const one = ({ file, ...run }: Run): Run => (file === undefined ? run : { ...run, ...to(file) });
  return blocks.map((block) => ({ ...block, runs: block.runs.map(one), ...(block.rows ? { rows: block.rows.map((row) => row.map((cell) => cell.map(one))) } : {}) }));
}

function runsOf(tokens: Token[], style: Omit<Run, "text"> = {}): Run[] {
  return tokens.flatMap((t): Run[] => {
    switch (t.type) {
      case "br": return [{ ...style, text: "\n" }];
      case "strong": return runsOf(childrenOf(t), { ...style, bold: true });
      case "codespan": return [{ ...style, code: true, text: (t as Tokens.Codespan).text }];
      case "link": {
        const to = leadsTo((t as Tokens.Link).href);
        const inner = runsOf(childrenOf(t), { ...style, ...to });
        return to.note === undefined ? inner : [{ ...style, ...to, text: inner.map(({ text }) => text).join("") }];
      }
      case "image": return [{ ...style, text: `[${(t as Tokens.Image).text || (t as Tokens.Image).href}]` }];
      case "checkbox": return [];
    }
    const inner = childrenOf(t);
    return inner.length ? runsOf(inner, style) : [{ ...style, text: (t as Tokens.Text).text ?? t.raw }];
  });
}

/** pictures: 글에 적힌 주소마다의 그림. 없는 그림은 이름만 적는다. */
export function blocksOf(text: string, pictures: ReadonlyMap<string, Picture> = new Map()): Block[] {
  return read(parseMarkdown(text), 0, pictures);
}

/** 글에 넣은 그림의 주소들. */
export function picturesIn(text: string): string[] {
  const find = (tokens: Token[]): string[] => tokens.flatMap((t) => (t.type === "image" ? [(t as Tokens.Image).href] : find(childrenOf(t))));
  return [...new Set(find(parseMarkdown(text)))];
}

function read(tokens: Token[], depth: number, pictures: ReadonlyMap<string, Picture>): Block[] {
  return tokens.flatMap((t): Block[] => {
    switch (t.type) {
      case "space": return [];
      case "hr": return [{ kind: "rule", runs: [] }];
      case "heading": return [{ kind: "heading", depth: (t as Tokens.Heading).depth, runs: runsOf(childrenOf(t)) }];
      case "code": return [{ kind: "code", runs: [{ text: (t as Tokens.Code).text }] }];
      case "blockquote": return read(childrenOf(t), depth, pictures).map((b) => (b.kind === "text" ? { ...b, kind: "quote" } : b));
      case "table": {
        const { header, rows } = t as Tokens.Table;
        return [{ kind: "table", runs: [], rows: [header, ...rows].map((row) => row.map((cell) => runsOf(cell.tokens))) }];
      }
      case "list": {
        const list = t as Tokens.List;
        return list.items.flatMap((item, i): Block[] => {
          const nested = item.tokens.filter((x) => x.type === "list");
          const own = item.tokens.filter((x) => x.type !== "list");
          const mark = item.task ? (item.checked ? "☑" : "☐") : list.ordered ? `${Number(list.start || 1) + i}.` : "•";
          return [{ kind: "item", depth, mark, runs: runsOf(own) }, ...read(nested, depth + 1, pictures)];
        });
      }
    }
    // 그림은 글 사이에 따로 놓는다.
    const parts: Block[] = [];
    let words: Token[] = [];
    const end = () => {
      if (words.some((word) => word.type !== "br" && word.raw.trim())) parts.push({ kind: "text", runs: runsOf(words) });
      words = [];
    };
    for (const inner of t.type === "paragraph" ? childrenOf(t) : [t]) {
      const picture = inner.type === "image" && pictures.get((inner as Tokens.Image).href);
      if (!picture) {
        words.push(inner);
        continue;
      }
      end();
      parts.push({ kind: "image", runs: runsOf([inner]), picture });
    }
    end();
    return parts;
  });
}
