import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { views } from "./app.js";
import { noteOf, shortStatus, statusLabel } from "./format.js";
import { BOOKS, languageOf, speakLike } from "./languages.js";
import { groups } from "./overview.js";
import { PHASE_LABEL, PHASE_SHORT } from "./phase.js";
import { GROUPS, IDLE, LOOK } from "./runs.js";
import { tones } from "./timeline.js";
import { locale, say, speak } from "./words.js";

const here = new URL("./", import.meta.url);
const files = readdirSync(here).filter((name) => /\.tsx?$/.test(name) && !name.includes(".test.")).map((name) =>
  ts.createSourceFile(name, readFileSync(new URL(name, here), "utf8"), ts.ScriptTarget.Latest, true));

function visit(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node);
  ts.forEachChild(node, (child) => visit(child, see));
}
const isSay = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "say";

/** 표에 담아 두고 그리는 자리에서 say(표[...])로 옮기는 글. */
const listed = [
  ...views, ...groups.map(([, label]) => label), ...tones.map(([, label]) => label),
  ...Object.values(PHASE_SHORT), ...Object.values(PHASE_LABEL), ...Object.values(LOOK).map(([, , label]) => label), ...GROUPS.map(([title]) => title), IDLE,
  // 노드와 시도의 상태 (@mshr/core)
  "succeeded", "failed", "running", "waiting", "stopped", "cached", "skipped",
];
const said = new Set<string>(listed);
for (const file of files) visit(file, (node) => {
  if (!isSay(node)) return;
  const [text] = node.arguments;
  if (text && ts.isStringLiteralLike(text)) said.add(text.text);
});
const holes = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();

afterEach(() => {
  vi.unstubAllGlobals();
  speak({});
});

it("reads every file in words/", () => {
  expect(readdirSync(new URL("../words/", here)).sort()).toEqual(Object.keys(BOOKS).map((language) => `${language}.json`).sort());
});

describe.each(Object.entries(BOOKS))("%s.json", (_, book: Record<string, string>) => {
  it("has every text the map says, and nothing it no longer says", () => {
    expect([...said].filter((text) => !(text in book))).toEqual([]);
    expect(Object.keys(book).filter((text) => !said.has(text))).toEqual([]);
  });

  it("fills in the same values", () => {
    for (const [from, to] of Object.entries(book)) expect([from, holes(to)]).toEqual([from, holes(from)]);
  });
});

it("wraps the text it draws", () => {
  // 글을 그대로 그리면 다른 말로 바꿔도 영어로 남는다. 이름은 어느 말에서나 같다.
  const names = new Set(["mshr", "Enter", "Alt", "Esc"]);
  const seen = new Set(["title", "aria-label", "aria-description", "aria-roledescription", "aria-valuetext", "placeholder", "alt", "label"]);
  const bare: string[] = [];
  /** 그려질 식 안에 그대로 적힌 글. say에 넘기는 것과 비교에만 쓰는 것은 뺀다. */
  const drawn = (node: ts.Node, note: (text: string) => void): void => {
    if (isSay(node) || ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isFunctionLike(node)) return;
    if (ts.isStringLiteralLike(node)) return note(node.text);
    if (ts.isTemplateExpression(node)) {
      note(node.head.text);
      for (const span of node.templateSpans) {
        note(span.literal.text);
        drawn(span.expression, note);
      }
    } else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach((part) => drawn(part, note));
    else if (ts.isBinaryExpression(node)) {
      if (["&&", "||", "??", "+"].includes(node.operatorToken.getText())) {
        if (node.operatorToken.getText() !== "&&") drawn(node.left, note);
        drawn(node.right, note);
      }
    } else if (ts.isParenthesizedExpression(node)) drawn(node.expression, note);
  };
  for (const file of files) visit(file, (node) => {
    const note = (text: string) => {
      if ((text.match(/[A-Za-z]{2,}/g) ?? []).some((word) => !names.has(word))) bare.push(`${file.fileName}: ${text.trim()}`);
    };
    if (ts.isJsxText(node)) note(node.text);
    else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) drawn(node.expression, note);
    else if (ts.isJsxAttribute(node) && seen.has(node.name.getText()) && node.initializer) {
      drawn(ts.isJsxExpression(node.initializer) ? node.initializer.expression! : node.initializer, note);
    }
  });
  expect(bare).toEqual([]);
});

it("knows the nearest language to the one the app or the browser names", () => {
  // 데스크톱 앱의 src/lib/words.rs도 같은 이름을 같은 말로 안다.
  for (const [tag, language] of [
    ["ko", "ko"], ["ko-KR", "ko"], ["ja-JP", "ja"], ["es-419", "es"], ["fr-CA", "fr"], ["de-AT", "de"], ["pt-BR", "pt-BR"], ["pt-PT", "pt-BR"],
    ["zh", "zh-Hans"], ["zh-CN", "zh-Hans"], ["zh-Hans-HK", "zh-Hans"], ["zh-TW", "zh-Hant"], ["zh-Hant-TW", "zh-Hant"], ["zh-HK", "zh-Hant"], ["en-US", "en"],
    ["it-IT", undefined], ["kok-IN", undefined], ["", undefined],
  ] as const) expect([tag, languageOf(tag)]).toEqual([tag, language]);
});

it("keeps a card's note short and names the lead in a whole sentence", () => {
  const work = (end: number, status = "succeeded") => ({ kind: "work", start: 0, end, status });
  const node = { kind: "agent", status: "running", phase: "working", segments: [work(1), work(980)] } as never;
  expect(noteOf(node, 980)).toBe("16m · 2 tries");
  const waiting = { kind: "agent", status: "ready", phase: "lead", owner: "lead agent", segments: [] } as never;
  expect(statusLabel(waiting)).toBe("waiting for lead agent");
  speak(BOOKS.fr, "fr");
  expect([noteOf(node, 980), statusLabel(waiting)]).toEqual(["16 min · 2 essais", "attend l’agent principal"]);
});

it("speaks the first language it knows, and English when it knows none", () => {
  const root = { lang: "" };
  vi.stubGlobal("document", { documentElement: root });
  speakLike(["it-IT", "ko-KR", "ja"]);
  expect([say("Approve"), shortStatus({ status: "failed" } as never), locale, root.lang]).toEqual(["승인", "실패", "ko", "ko"]);
  // 영어를 더 앞에 둔 사람에게는 영어로 보인다.
  speakLike(["en-GB", "ko"]);
  expect([say("Approve"), locale, root.lang]).toEqual(["Approve", undefined, "en"]);
  speakLike(["it-IT"]);
  expect([say("Approve"), root.lang]).toEqual(["Approve", "en"]);
});
