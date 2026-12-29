import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { secs } from "../../ui/app/format.js";
import { PHASE_SHORT } from "../../ui/app/phase.js";
import { LOOK as RUNS } from "../../ui/app/runs.js";
import ko from "../words/ko.json";
import { LOOK as STEPS } from "./task.js";
import { fromCore, say, speakIn } from "./words.js";

const at = (path: string) => new URL(path, import.meta.url);
/** 주석을 뺀 소스. */
const sources = (dir: string, only: RegExp) => readdirSync(at(dir)).filter((name) => only.test(name) && !name.includes(".test."))
  .map((name) => [name, readFileSync(at(`${dir}${name}`), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")] as const);
const rust = sources("../src/", /\.rs$/);
const script = [...sources("./", /\.ts$/), ...sources("../../ui/app/", /\.tsx?$/)];

const LITERAL = String.raw`"((?:[^"\\]|\\.)*)"`;
const literals = (text: string, before: string) => [...text.matchAll(new RegExp(before + LITERAL, "g"))].map((m) => JSON.parse(`"${m[1]}"`) as string);
/** 표에 담아 두고 쓰는 자리에서 say(표[...])로 옮기는 글. */
const listed = [
  ...Object.values(PHASE_SHORT), ...Object.values(RUNS).map(([, , label]) => label), ...Object.values(STEPS).flatMap(({ open, done }) => [open, done]),
  "succeeded", "failed", "running", "waiting", "stopped", "cached", "skipped",
];
const said = new Set([...rust.flatMap(([, text]) => literals(text, String.raw`\b(?:say|word)!\(\s*`)), ...script.flatMap(([, text]) => literals(text, String.raw`\bsay\(\s*`)), ...listed]);
const holes = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();

afterEach(() => speakIn("en"));

describe("ko.json", () => {
  it("has every text the app says, and nothing it no longer says", () => {
    expect([...said].filter((text) => !(text in ko.app))).toEqual([]);
    expect(Object.keys(ko.app).filter((text) => !said.has(text))).toEqual([]);
  });

  it("fills in the same values", () => {
    for (const [from, to] of Object.entries({ ...ko.app, ...ko.core })) expect([from, holes(to)]).toEqual([from, holes(from)]);
  });

  it("knows core's messages by the text core has now", () => {
    const plain = (text: string) => text.replace(/\$?\{[^{}]*\}/g, "{}");
    const core = sources("../../core/src/", /^(skill-moves|work-trees)\.ts$/).map(([, text]) => plain(text)).join("\n");
    expect(Object.keys(ko.core).filter((text) => !core.includes(plain(text)))).toEqual([]);
  });
});

it("wraps the text the window draws", () => {
  // 글을 그대로 그리면 다른 말로 바꿔도 영어로 남는다.
  const bare = rust.flatMap(([name, text]) => literals(text, String.raw`(?:\.child|Hint::view|heading|Input::new|set_hint)\(\s*`).filter((found) => /[A-Za-z]{2}/.test(found)).map((found) => `${name}: ${found}`));
  expect(bare).toEqual([]);
});

it("speaks Korean once told to, and leaves unknown text alone", () => {
  expect([say("{n} files", { n: 3 }), secs(75), fromCore("Say when to use it.")]).toEqual(["3 files", "75.0s", "Say when to use it."]);
  speakIn("ko");
  expect([say("{n} files", { n: 3 }), secs(75), say("Nobody wrote this")]).toEqual(["파일 3개", "75.0초", "Nobody wrote this"]);
  expect(fromCore("there already is a skill named notes: /home/me/.agents/skills/notes")).toBe("같은 이름의 스킬이 이미 있어요: notes (/home/me/.agents/skills/notes)");
  expect(fromCore("EACCES: permission denied")).toBe("EACCES: permission denied");
});
