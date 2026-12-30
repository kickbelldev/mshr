import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { secs } from "../../../ui/app/format.js";
import { BOOKS as MAP } from "../../../ui/app/languages.js";
import { LOOK as STEPS } from "../features/task/task.js";
import { BOOKS, fromCore, say, speakIn } from "./words.js";

const at = (path: string) => new URL(path, import.meta.url);
/** 주석을 뺀 소스. */
const sources = (dir: string, only: RegExp) => readdirSync(at(dir), { recursive: true, encoding: "utf8" }).filter((name) => only.test(name) && !name.includes(".test."))
  .map((name) => [name, readFileSync(at(`${dir}${name}`), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")] as const);
const rust = sources("../../src/", /\.rs$/);
const script = sources("../", /\.ts$/);

const LITERAL = String.raw`"((?:[^"\\]|\\.)*)"`;
const literals = (text: string, before: string) => [...text.matchAll(new RegExp(before + LITERAL, "g"))].map((m) => JSON.parse(`"${m[1]}"`) as string);
/** 표에 담아 두고 쓰는 자리에서 say(표[...])로 옮기는 글. */
const listed = Object.values(STEPS).flatMap(({ open, done, failed }) => [open, done, failed]);
const said = new Set([...rust.flatMap(([, text]) => literals(text, String.raw`\b(?:say|word)!\(\s*`)), ...script.flatMap(([, text]) => literals(text, String.raw`\bsay\(\s*`)), ...listed]);
const holes = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();

afterEach(() => speakIn("en"));

it("offers in the menu every language there is a file for", () => {
  const files = readdirSync(at("../../words/")).map((name) => name.replace(".json", "")).sort();
  const menu = [...rust.find(([name]) => name === "lib/words.rs")![1].match(/= languages!\[([^\]]*)\]/)![1]!.matchAll(/^\s*"([^"]+)" "/gm)].map((m) => m[1]!);
  expect([Object.keys(BOOKS).sort(), Object.keys(MAP).sort(), menu.sort()]).toEqual([files, files, files]);
});

describe.each(Object.entries(BOOKS) as [keyof typeof BOOKS, typeof BOOKS.ko][])("%s.json", (language, { app, core }) => {
  // 지도 화면의 글은 packages/ui/words에 한 번만 적는다. 그쪽의 빠진 글은 packages/ui/app/words.test.ts가 찾는다.
  const map: Record<string, string> = MAP[language];
  it("has every text only the app says, and nothing it no longer says", () => {
    expect([...said].filter((text) => !(text in map) && !(text in app))).toEqual([]);
    expect(Object.keys(app).filter((text) => text in map)).toEqual([]);
    expect(Object.keys(app).filter((text) => !said.has(text))).toEqual([]);
  });

  it("fills in the same values", () => {
    for (const [from, to] of Object.entries({ ...app, ...core })) expect([from, holes(to)]).toEqual([from, holes(from)]);
  });

  it("knows core's messages by the text core has now", () => {
    const plain = (text: string) => text.replace(/\$?\{[^{}\n]*\}/g, "{}");
    const source = sources("../../../project/src/", /^(skill-moves|work-trees)\.ts$/).map(([, text]) => plain(text)).join("\n");
    expect(Object.keys(core).filter((text) => !source.includes(plain(text)))).toEqual([]);
  });
});

it("wraps the text the window draws", () => {
  // 글을 그대로 그리면 다른 말로 바꿔도 영어로 남는다.
  const bare = rust.flatMap(([name, text]) => literals(text, String.raw`(?:\.child|Hint::view|heading|Input::new|set_hint)\(\s*`).filter((found) => /[A-Za-z]{2}/.test(found)).map((found) => `${name}: ${found}`));
  expect(bare).toEqual([]);
});

it("writes dates in every language", () => {
  for (const language of Object.keys(BOOKS)) expect(new Date(0).toLocaleString(language, { dateStyle: "medium" })).toBeTruthy();
});

it("speaks Korean once told to, and leaves unknown text alone", () => {
  expect([say("{n} files", { n: 3 }), secs(75), fromCore("Say when to use it.")]).toEqual(["3 files", "75.0s", "Say when to use it."]);
  speakIn("ko");
  expect([say("{n} files", { n: 3 }), secs(75), say("Nobody wrote this")]).toEqual(["파일 3개", "75.0초", "Nobody wrote this"]);
  expect(fromCore("there already is a skill named notes: /home/me/.agents/skills/notes")).toBe("같은 이름의 스킬이 이미 있어요: notes (/home/me/.agents/skills/notes)");
  expect(fromCore("EACCES: permission denied")).toBe("EACCES: permission denied");
});
