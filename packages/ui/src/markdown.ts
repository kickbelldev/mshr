import type { MapData } from "@mshr/core";
import { Lexer, type Token, Tokenizer, type Tokens } from "marked";

/**
 * 사람과 에이전트가 쓴 글의 서식. 화면(app/markdown.tsx)과 그림을 읽는 서버가 같은 해석을 쓴다.
 *
 * 문법은 GFM이고 줄바꿈은 그대로 살린다. 보통 글을 서식으로 잘못 읽어 글자가 사라지지 않게 다음만 다르다.
 *  - `_`와 한 개짜리 `~`는 서식이 아니다: `src/__tests__`, `10~20개`.
 *  - `*`는 경로에 든 별표을 건드리지 않고, 뒤에 조사가 바로 붙어도 닫힌다: `**"값"**은`.
 *  - HTML, 참조 정의, 밑줄(---)로 만드는 제목은 쓰지 않고 글자 그대로 보인다. 표의 칸에 적은 `<br>`만 줄바꿈이다: 칸 안에서 줄을 바꿀 다른 방법이 없다.
 */
class Written extends Tokenizer {
  override html() { return undefined; }
  private inCell = false;
  override tag(src: string): Tokens.Tag | undefined {
    const raw = this.inCell ? /^<br\s*\/?>/i.exec(src)?.[0] : undefined;
    // 형식에 없을 뿐, 줄바꿈 토큰을 그대로 넘겨도 된다.
    return raw === undefined ? undefined : { type: "br", raw } as unknown as Tokens.Tag;
  }
  override table(src: string): Tokens.Table | undefined {
    const table = super.table(src);
    this.inCell = true;
    for (const cell of [table?.header ?? [], ...(table?.rows ?? [])].flat()) if (/<br/i.test(cell.text)) cell.tokens = this.lexer.inlineTokens(cell.text);
    this.inCell = false;
    return table;
  }
  override def() { return undefined; }
  override lheading() { return undefined; }

  /** masked는 코드와 링크를 같은 길이의 다른 글자로 가린 글이다. */
  override emStrong(src: string, masked: string, prev = ""): Tokens.Em | Tokens.Strong | undefined {
    const found = /^(\*{1,3})(?![\s*/.,)])(?:[\s\S]*?[^\s*])\1(?!\*)/.exec(masked.slice(-src.length));
    if (!found || prev === "*") return undefined;
    const stars = found[1]!;
    const raw = src.slice(0, found[0].length);
    if (stars === "*" && (/\w/.test(prev) || /^\w/.test(src.slice(raw.length)))) return undefined;
    const text = raw.slice(stars.length, -stars.length);
    const tokens = this.lexer.inlineTokens(text);
    if (stars === "*") return { type: "em", raw, text, tokens };
    return { type: "strong", raw, text, tokens: stars === "**" ? tokens : [{ type: "em", raw, text, tokens }] };
  }

  override del(src: string): Tokens.Del | undefined {
    const found = /^~~(?![\s~])([\s\S]*?[^\s~])~~(?!~)/.exec(src);
    return found ? { type: "del", raw: found[0], text: found[1]!, tokens: this.lexer.inlineTokens(found[1]!) } : undefined;
  }

  override url(src: string): Tokens.Link | undefined {
    const raw = urlAt(src);
    return raw === undefined ? undefined : { type: "link", raw, text: raw, href: raw, tokens: [{ type: "text", raw, text: raw, escaped: false }] };
  }
}

const HANGUL = "\\u3131-\\u318e\\uac00-\\ud7a3";
/** 주소에 붙여 쓴 말. 영어나 숫자 뒤의 한글은 뒤에 주소가 더 이어지지 않으면 조사다: `/a에서`. `/2024년_보고서`는 주소다. */
const TAIL = new RegExp(`(?<=[a-z\\d])[${HANGUL}]+(?:[(),;!].*)?$`, "i");
/** 괄호로 붙인 설명: `/a(공식)`. `/서울_(동음이의)`는 주소다. */
const ASIDE = new RegExp(`(?<=[a-z\\d/])\\((?=[${HANGUL}]).*$`, "i");
/** 한글로 끝나는 주소 뒤의 조사. 이름의 끝일 수도 있는 한 글자(제주도, 마을)는 `/` 바로 뒤에서만 조사로 본다. */
const PARTICLE = /(?:(?<=\/)[은이가을의에로와과도만]|[는를]|에서[는도]?|에는|으로[는도]?|까지|부터|입니다|이?에요|예요|이며|이고|이?라[는고])$/;

/** 글의 맨 앞에 그냥 적은 웹 주소. 주소에는 한글도 든다. 바로 뒤에 붙은 조사와 문장 부호는 주소가 아니다. */
export function urlAt(src: string): string | undefined {
  const found = /^https?:\/\/(?:[^\s<>"'`|()/?#]+)(?:[/?#][^\s<>"'`|]*)?/i.exec(src)?.[0];
  if (!found) return undefined;
  const bare = (url: string) => url.replace(/[.,;:!?*~]+$/, "");
  const url = bare(bare(closed(found.replace(TAIL, "").replace(ASIDE, ""))).replace(TAIL, "").replace(PARTICLE, ""));
  return /^https?:(?:\/\/)?$/i.test(url) ? undefined : url;
}
/** 짝이 없는 괄호부터는 주소를 감싼 글의 것이다. */
function closed(url: string): string {
  const open: number[] = [];
  for (let i = 0; i < url.length; i++) {
    if (url[i] === "(") open.push(i);
    else if (url[i] === ")" && open.pop() === undefined) return url.slice(0, i);
  }
  return open.length ? url.slice(0, open[0]) : url;
}

export const parseMarkdown = (text: string): Token[] => new Lexer({ gfm: true, breaks: true, tokenizer: new Written() }).lex(text);

/** 토큰 바로 아래의 토큰 (목록의 항목, 표의 칸까지). */
export function childrenOf(token: Token): Token[] {
  if (token.type === "list") return (token as Tokens.List).items;
  if (token.type === "table") return [(token as Tokens.Table).header, ...(token as Tokens.Table).rows].flat().flatMap((cell) => cell.tokens);
  return (token as Tokens.Generic).tokens ?? [];
}

function* walk(tokens: Token[]): Generator<Token> {
  for (const token of tokens) {
    yield token;
    yield* walk(childrenOf(token));
  }
}

const BLOCKS = new Set(["paragraph", "heading", "list_item", "blockquote", "code", "table", "space", "hr"]);

/** 서식을 뺀 글: 한 줄 미리보기와 툴팁. 그림은 설명만 남긴다. */
export function plainText(text: string): string {
  const read = (tokens: Token[]): string => tokens.map((t) => {
    const inner = childrenOf(t);
    const own = t.type === "br" || t.type === "space" ? "\n" : t.type === "hr" || t.type === "checkbox" ? ""
      : t.type === "table" ? inner.map((c) => read([c])).join(" ")
      : inner.length && t.type !== "image" ? read(inner)
      : t.type === "image" ? t.text || (t as Tokens.Image).href.split(/[\\/]/).pop()!
      : (t as Tokens.Text).text ?? t.raw;
    return t.type === "list" ? `\n${own}` : BLOCKS.has(t.type) ? `${own}\n` : own;
  }).join("");
  return read(parseMarkdown(text)).replace(/\n{2,}/g, "\n").trim();
}

export const imagesOf = (tokens: Token[]): Tokens.Image[] => [...walk(tokens)].filter((t): t is Tokens.Image => t.type === "image");

/** 다른 서버의 그림. 화면은 네트워크를 쓰지 않으므로 링크로만 보인다. */
export const isRemote = (href: string) => /^https?:\/\//i.test(href);

/** 화면이 서식으로 보이는 글 전부. 명령 노드의 명령과 출력은 글자 그대로 보인다. */
function* writtenIn(map: MapData): Generator<string | undefined> {
  for (const m of map.messages ?? []) yield* [m.text, m.context, ...(m.options ?? []), m.answer?.text];
  for (const n of map.nodes) if (n.kind !== "run") yield* [n.text, ...(n.options ?? []).map((option) => option.text), n.summary, ...n.segments.map((s) => s.summary)];
}

/** 지도의 글이 가리키는 이 컴퓨터의 그림. 서버는 여기 있는 것만 읽어 준다. */
export function mapImages(map: MapData): Set<string> {
  const found = new Set<string>();
  for (const text of writtenIn(map)) {
    if (text?.includes("![")) for (const image of imagesOf(parseMarkdown(text))) if (!isRemote(image.href)) found.add(image.href);
  }
  return found;
}
