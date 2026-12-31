import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { blocksOf, plainRuns, relinked } from "./blocks.js";
import { fixed, pathsOf, samePath } from "./links.js";

it("reads the ways agents write a path", () => {
  const first = (href: string) => pathsOf(href, "/work/조사")[0];
  expect(["보고서.md", "../a/b.md", "/work/x%20y.md", "file:///work/x.md", "~/x.md", "100%.md", "a%20b #1.md"].map(first)).toEqual([
    "/work/조사/보고서.md", "/work/a/b.md", "/work/x y.md", "/work/x.md", join(homedir(), "x.md"), "/work/조사/100%.md", "/work/조사/a b #1.md",
  ]);
  for (const href of ["cart.js:12", "cart.js:12:3", "cart.js:12-20", "cart.js#L12"]) expect(pathsOf(href, "/w")).toContain("/w/cart.js");
  // 결과의 글에 든 상대 경로는 그 글의 폴더에서 읽어 둔다.
  expect(pathsOf(fixed("../비교표.csv", "/w/notes"), "/elsewhere")).toContain("/w/비교표.csv");
  expect(samePath("/w/한글".normalize("NFD"), "/w/한글")).toBe(true);
});

it("tells web links from files, and from links that lead nowhere", () => {
  const runs = (text: string) => blocksOf(text)[0]!.runs.map(({ link, file }) => link ?? file);
  expect(runs("[a](https://ko.wikipedia.org/wiki/지식)")).toEqual(["https://ko.wikipedia.org/wiki/%EC%A7%80%EC%8B%9D"]);
  expect(["a.md", "/w/a.md:3", "file:///w/a.md", "a.js:12"].map((to) => runs(`[a](${to})`))).toEqual([["a.md"], ["/w/a.md:3"], ["file:///w/a.md"], ["a.js:12"]]);
  expect(["#top", "mailto:a@b.c", "javascript:alert(1)", "//host/x"].map((to) => runs(`[a](${to})`))).toEqual([[undefined], [undefined], [undefined], [undefined]]);
  expect(relinked(blocksOf("| a |\n| - |\n| [x](y.md) |"), (file) => ({ note: `memory/${file}` }))[0]!.rows![1]![0]).toEqual([{ text: "x", note: "memory/y.md" }]);
});

it("finds web addresses in text without markup", () => {
  expect(plainRuns("참고: https://example.com/a입니다. 끝")).toEqual([{ text: "참고: " }, { text: "https://example.com/a", link: "https://example.com/a" }, { text: "입니다. 끝" }]);
  expect(plainRuns("글")).toEqual([{ text: "글" }]);
});
