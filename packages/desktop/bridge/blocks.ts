/** 에이전트와 사용자가 쓴 글을 앱이 그릴 문단으로 옮긴다. 해석은 지도 화면과 같은 것을 쓴다 (packages/ui/src/markdown.ts). */
import type { Token, Tokens } from "marked";
import { childrenOf, parseMarkdown } from "../../ui/src/markdown.js";

export interface Run { text: string; bold?: boolean; code?: boolean; link?: string }
export interface Block { kind: "text" | "heading" | "item" | "quote" | "code"; runs: Run[]; depth?: number; mark?: string }

export const plain = (text: string): Block[] => [{ kind: "code", runs: [{ text }] }];

function runsOf(tokens: Token[], style: Omit<Run, "text"> = {}): Run[] {
  return tokens.flatMap((t): Run[] => {
    switch (t.type) {
      case "br": return [{ ...style, text: "\n" }];
      case "strong": return runsOf(childrenOf(t), { ...style, bold: true });
      case "codespan": return [{ ...style, code: true, text: (t as Tokens.Codespan).text }];
      case "link": return runsOf(childrenOf(t), { ...style, link: (t as Tokens.Link).href });
      case "image": return [{ ...style, text: `[${(t as Tokens.Image).text || (t as Tokens.Image).href}]` }];
      case "checkbox": return [];
    }
    const inner = childrenOf(t);
    return inner.length ? runsOf(inner, style) : [{ ...style, text: (t as Tokens.Text).text ?? t.raw }];
  });
}

export function blocksOf(text: string, depth = 0): Block[] {
  return read(parseMarkdown(text), depth);
}

function read(tokens: Token[], depth: number): Block[] {
  return tokens.flatMap((t): Block[] => {
    switch (t.type) {
      case "space":
      case "hr":
        return [];
      case "heading": return [{ kind: "heading", runs: runsOf(childrenOf(t)) }];
      case "code": return [{ kind: "code", runs: [{ text: (t as Tokens.Code).text }] }];
      case "blockquote": return read(childrenOf(t), depth).map((b) => (b.kind === "text" ? { ...b, kind: "quote" } : b));
      case "table": {
        const { header, rows } = t as Tokens.Table;
        return [header, ...rows].map((row, i) => ({
          kind: "text", runs: row.flatMap((cell, c) => [...(c ? [{ text: "  ·  " }] : []), ...runsOf(cell.tokens, i === 0 ? { bold: true } : {})]),
        }));
      }
      case "list": {
        const list = t as Tokens.List;
        return list.items.flatMap((item, i): Block[] => {
          const nested = item.tokens.filter((x) => x.type === "list");
          const own = item.tokens.filter((x) => x.type !== "list");
          const mark = item.task ? (item.checked ? "☑" : "☐") : list.ordered ? `${Number(list.start || 1) + i}.` : "•";
          return [{ kind: "item", depth, mark, runs: runsOf(own) }, ...read(nested, depth + 1)];
        });
      }
    }
    return [{ kind: "text", runs: runsOf([t]) }];
  });
}
