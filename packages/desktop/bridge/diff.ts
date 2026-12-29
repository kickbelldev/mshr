/**
 * 한 파일의 전과 후를 나란히 보일 모양으로 바꾼다: 양쪽의 줄, 어디가 어디로 바뀌었는지, 바뀐 단어, 코드의 색.
 */
import { common, createLowlight } from "lowlight";

/** 코드의 한 조각. look: 코드에서 무엇인지. mark: 바뀐 줄 안에서 바뀐 단어. */
export interface Piece { text: string; look?: Look; mark?: true }
export type Look = "keyword" | "string" | "comment" | "number" | "name";
/**
 * 위에서부터 차례로. old와 now는 양쪽에서 시작하는 줄(0부터)과 줄 수.
 * same: 그대로. fold: 그대로여서 접어 둔 줄. changed: 바뀐 줄. added, removed: 한쪽에만 있는 줄.
 */
export interface Part { kind: "same" | "fold" | "changed" | "added" | "removed"; old: [number, number]; now: [number, number] }
export interface Diff { old: Piece[][]; now: Piece[][]; parts: Part[]; cut: boolean }

/** 한쪽에 보일 줄 수와 한 줄의 글자 수. 더 긴 것은 뒤를 자른다. */
const LINES = 10_000;
const WIDTH = 1000;
/** 이보다 긴 파일은 색을 입히지 않는다. */
const PAINT = 400_000;
/** 바뀐 곳 둘레에 늘 보이는 줄 수. 접어서 이만큼도 줄지 않으면 접지 않는다. */
const NEAR = 4;
const FOLD = 4;

/** 바뀌지 않은 줄까지 모두 담은 patch를 읽는다. path는 코드의 종류를 알아내는 데 쓴다. */
export function diffOf(patch: string, path: string): Diff {
  const [old, now]: [string[], string[]] = [[], []];
  const parts: Part[] = [];
  let cut = false;
  const lines = patch.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@ "));
  for (const line of first < 0 ? [] : lines.slice(first + 1, -1)) {
    // 줄 끝에 줄바꿈이 없다는 표시
    if (line[0] === "\\") continue;
    if (old.length >= LINES || now.length >= LINES) {
      cut = true;
      break;
    }
    const kind = line[0] === "-" ? "removed" : line[0] === "+" ? "added" : "same";
    let part = parts.at(-1);
    if (!part || (part.kind === "same") !== (kind === "same")) parts.push((part = { kind, old: [old.length, 0], now: [now.length, 0] }));
    else if (part.kind !== kind) part.kind = "changed";
    const text = shown(line.slice(1));
    if (kind !== "added") part.old[1] = old.push(text) - part.old[0];
    if (kind !== "removed") part.now[1] = now.push(text) - part.now[0];
  }
  const marks = { old: new Map<number, Span[]>(), now: new Map<number, Span[]>() };
  for (const part of parts) {
    if (part.kind !== "changed") continue;
    const [a, b] = wordsOf(old.slice(part.old[0], part.old[0] + part.old[1]), now.slice(part.now[0], part.now[0] + part.now[1]));
    a.forEach((spans, i) => marks.old.set(part.old[0] + i, spans));
    b.forEach((spans, i) => marks.now.set(part.now[0] + i, spans));
  }
  const dress = (texts: string[], spans: Map<number, Span[]>) => painted(texts, path).map((line, i) => marked(line, spans.get(i) ?? []));
  return { old: dress(old, marks.old), now: dress(now, marks.now), parts: folded(parts), cut };
}

/** 화면에 그대로 찍을 글: 탭은 네 칸 자리에 맞춘 빈칸으로, 한 줄로 뭉친 파일은 앞부분만. */
function shown(text: string): string {
  let out = "";
  for (const part of text.replace(/\r$/, "").slice(0, WIDTH).split(/(\t)/)) out += part === "\t" ? " ".repeat(4 - (out.length % 4)) : part;
  return text.length > WIDTH ? `${out}…` : out;
}

/** 길게 이어지는 그대로인 줄을 접는다. 파일의 처음과 끝에서는 바뀐 곳에 붙은 쪽만 남긴다. */
function folded(parts: Part[]): Part[] {
  return parts.flatMap((part, i): Part[] => {
    if (part.kind !== "same") return [part];
    const [head, tail] = [i > 0 ? NEAR : 0, i < parts.length - 1 ? NEAR : 0];
    const hidden = part.old[1] - head - tail;
    if (hidden < FOLD) return [part];
    const piece = (kind: Part["kind"], from: number, count: number): Part => ({ kind, old: [part.old[0] + from, count], now: [part.now[0] + from, count] });
    return [piece("same", 0, head), piece("fold", head, hidden), piece("same", head + hidden, tail)].filter((p) => p.old[1] > 0);
  });
}

type Span = [start: number, end: number];
const WORDS = /[\p{L}\p{N}_$]+|\s+|[=<>!+\-*/%&|^?:.]+|[^\s\p{L}\p{N}_$]/gu;
/** 견줄 단어 짝의 한도. 아주 큰 덩어리는 줄만 칠한다. */
const PAIRS = 4_000_000;

/** 바뀐 덩어리의 양쪽에서 달라진 단어의 자리를 줄마다. 거의 다 달라졌으면 짚지 않는다: 모두 칠하면 아무것도 짚지 않은 것과 같다. */
export function wordsOf(old: string[], now: string[]): [Span[][], Span[][]] {
  const split = (lines: string[]): string[] => lines.join("\n").match(WORDS) ?? [];
  const [a, b] = [split(old), split(now)];
  const none: [Span[][], Span[][]] = [old.map(() => []), now.map(() => [])];
  if (a.length * b.length > PAIRS) return none;
  // 뒤에서부터 채운 가장 긴 공통 부분의 길이
  const wide = b.length + 1;
  const best = new Uint32Array((a.length + 1) * wide);
  const weight = (word: string) => (/^\s/.test(word) ? 1 : 2 + word.length);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * wide + j] = a[i] === b[j] ? best[(i + 1) * wide + j + 1]! + weight(a[i]!) : Math.max(best[(i + 1) * wide + j]!, best[i * wide + j + 1]!);
    }
  }
  const [keptA, keptB] = [new Set<number>(), new Set<number>()];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      keptA.add(i++);
      keptB.add(j++);
    } else if (best[(i + 1) * wide + j]! >= best[i * wide + j + 1]!) i++;
    else j++;
  }
  const letters = (words: string[], kept?: Set<number>) => words.reduce((sum, word, i) => sum + (/^\s/.test(word) || (kept && !kept.has(i)) ? 0 : word.length), 0);
  if (letters(a, keptA) < 0.3 * Math.min(letters(a), letters(b))) return none;
  return [spansOf(a, joined(a, keptA), old.length), spansOf(b, joined(b, keptB), now.length)];
}

/** 달라진 단어 사이에 우연히 같은 기호만 남으면 그것도 달라진 것으로 본다. 잘게 끊긴 칠은 읽히지 않는다. */
function joined(words: string[], kept: Set<number>): Set<number> {
  const out = new Set(kept);
  for (let i = 0; i < words.length;) {
    let end = i;
    while (end < words.length && kept.has(end)) end++;
    const run = words.slice(i, end);
    if (i > 0 && end < words.length && !run.some((word) => /[\p{L}\p{N}\n]/u.test(word))) for (let k = i; k < end; k++) out.delete(k);
    i = end + 1;
  }
  return out;
}

function spansOf(words: string[], kept: Set<number>, count: number): Span[][] {
  const lines: Span[][] = Array.from({ length: count }, () => []);
  let [line, at] = [0, 0];
  words.forEach((word, i) => {
    const blank = /^\s/.test(word);
    // 달라진 단어 사이의 빈칸은 함께 칠해 끊겨 보이지 않게 한다.
    const changed = blank ? i > 0 && i < words.length - 1 && !kept.has(i - 1) && !kept.has(i + 1) : !kept.has(i);
    for (const [k, text] of word.split("\n").entries()) {
      if (k > 0) [line, at] = [line + 1, 0];
      if (changed && text && !(blank && at === 0)) {
        const last = lines[line]!.at(-1);
        if (last?.[1] === at) last[1] += text.length;
        else lines[line]!.push([at, at + text.length]);
      }
      at += text.length;
    }
  });
  return lines;
}

const lowlight = createLowlight(common);
const LOOKS: Record<string, Look> = {
  keyword: "keyword", literal: "keyword", built_in: "keyword", "selector-tag": "keyword", tag: "keyword", section: "keyword",
  string: "string", regexp: "string", code: "string",
  comment: "comment", quote: "comment", meta: "comment",
  number: "number", symbol: "number",
  title: "name", name: "name", attr: "name", attribute: "name", property: "name",
};

/** 코드의 종류는 파일 이름의 끝으로 안다. 모르는 종류면 색을 입히지 않는다. */
function painted(lines: string[], path: string): Piece[][] {
  const kind = path.split("/").at(-1)!.split(".").at(-1)!.toLowerCase();
  const text = lines.join("\n");
  if (!lines.length || !lowlight.registered(kind) || text.length > PAINT) return lines.map((line) => (line ? [{ text: line }] : []));
  const out: Piece[][] = [[]];
  const walk = (node: { type: string; value?: string; properties?: { className?: unknown }; children?: unknown[] }, look?: Look) => {
    if (node.type === "text") {
      for (const [i, part] of node.value!.split("\n").entries()) {
        if (i > 0) out.push([]);
        if (part) out.at(-1)!.push({ text: part, ...(look ? { look } : {}) });
      }
      return;
    }
    const names = Array.isArray(node.properties?.className) ? node.properties.className.map((name) => String(name).replace(/^hljs-/, "")) : [];
    // 문자열 안에 끼운 식은 문자열 색을 벗는다.
    const mine = names.includes("subst") ? undefined : names.map((name) => LOOKS[name]).find(Boolean) ?? look;
    for (const child of node.children ?? []) walk(child as typeof node, mine);
  };
  walk(lowlight.highlight(kind, text) as Parameters<typeof walk>[0]);
  return out;
}

/** 색을 입힌 줄을 바뀐 단어의 경계에서 한 번 더 나눈다. */
function marked(line: Piece[], spans: Span[]): Piece[] {
  if (!spans.length) return line;
  const out: Piece[] = [];
  let at = 0;
  for (const piece of line) {
    const end = at + piece.text.length;
    const edges = [...new Set([at, end, ...spans.flat().filter((edge) => edge > at && edge < end)])].sort((a, b) => a - b);
    for (let i = 0; i < edges.length - 1; i++) {
      const [from, to] = [edges[i]!, edges[i + 1]!];
      out.push({ ...piece, text: piece.text.slice(from - at, to - at), ...(spans.some(([s, e]) => s <= from && to <= e) ? { mark: true as const } : {}) });
    }
    at = end;
  }
  return out;
}
