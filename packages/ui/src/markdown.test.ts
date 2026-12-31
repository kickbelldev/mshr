import type { MapData } from "@mshr/core";
import type { Tokens } from "marked";
import { describe, expect, it } from "vitest";

import { mapImages, parseMarkdown, plainText, urlAt } from "./markdown.js";

const inline = (text: string) => (parseMarkdown(text)[0] as { tokens: { type: string; raw: string }[] }).tokens.map((t) => [t.type, t.raw]);

describe("text written by agents and the user", () => {
  it.each([
    "src/__tests__/a.ts and __init__.py",
    "packages/*/src/*.ts, src/**/*.ts test/**/*.ts",
    "2*3*4 takes 10~20s, then 30~40s",
    "<div onclick=x>a</div> &amp; b",
    "git@github.com:a/b",
  ])("keeps ordinary text as it is: %s", (text) => {
    expect(inline(text)).toEqual([["text", text]]);
  });

  it("closes emphasis and links before Korean particles", () => {
    expect(inline('**"값"**은')).toEqual([["strong", '**"값"**'], ["text", "은"]]);
    expect(inline("*강조*는")).toEqual([["em", "*강조*"], ["text", "는"]]);
    expect(inline("https://x.com/a에서")).toEqual([["link", "https://x.com/a"], ["text", "에서"]]);
    expect(inline("**b `**` c** d")[0]).toEqual(["strong", "**b `**` c**"]);
  });

  it.each([
    ["http://127.0.0.1:47811/서울/길찾기?곳=시청"], ["https://ko.wikipedia.org/wiki/서울"], ["https://ko.wikipedia.org/wiki/제주도"], ["https://한글.kr/안내"],
    ["https://x.com/2024년_보고서.pdf"], ["https://ko.wikipedia.org/wiki/서울_(동음이의)"], ["https://x.com/a#둘째-칸"], ["https://en.wikipedia.org/wiki/Go_(game)"],
  ])("takes the whole address, Korean and all: %s", (url) => {
    for (const after of ["", " 끝", ".", ", 끝", ")", ")에서"]) expect(urlAt(url + after)).toBe(url);
    expect(inline(`(${url})`)).toEqual([["text", "("], ["link", url], ["text", ")"]]);
  });

  it.each([
    ["https://x.com", "에서"], ["https://x.com/", "를"], ["https://x.com/", "에서"], ["https://x.com/a", "입니다."], ["https://x.com/a", "라고"], ["https://x.com/a", "(공식)"], ["https://x.com", "(공식 사이트)"],
    ["https://x.com/a", "입니다(공식)"], ["https://x.com/서울", "에서"], ["https://x.com/서울", "입니다."], ["https://x.com/서울_(동음이의)", "는"], ["https://x.com/서울", ")은"],
  ])("leaves out what is written right after it: %s%s", (url, after) => {
    expect(urlAt(url + after)).toBe(url);
  });

  it("does not drop reference definitions or turn a line above --- into a title", () => {
    expect(plainText("[note]: keep\nthis")).toBe("[note]: keep\nthis");
    expect(parseMarkdown("text\n---").map((t) => t.type)).toEqual(["paragraph", "hr"]);
  });

  it("breaks a line at <br> inside a table cell only", () => {
    const [table] = parseMarkdown("| a<br>b | `<br>` |\n| --- | --- |\n| **x**<br/>https://x.com/a<br>y | <b>z</b> |") as [Tokens.Table];
    const types = (cell: Tokens.TableCell) => cell.tokens.map((t) => [t.type, t.raw]);
    expect(types(table.header[0]!)).toEqual([["text", "a"], ["br", "<br>"], ["text", "b"]]);
    expect(types(table.header[1]!)).toEqual([["codespan", "`<br>`"]]);
    expect(types(table.rows[0]![0]!)).toEqual([["strong", "**x**"], ["br", "<br/>"], ["link", "https://x.com/a"], ["br", "<br>"], ["text", "y"]]);
    expect(types(table.rows[0]![1]!)).toEqual([["text", "<b>z</b>"]]);
    expect(inline("a<br>b")).toEqual([["text", "a<br>b"]]);
  });

  it("reads as plain text in previews", () => {
    expect(plainText("## 결과\n- **a**\n  - `b`\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n![](/tmp/shot.png) [문서](d.md)")).toBe("결과\na\nb\nx y 1 2\nshot.png 문서");
  });

  it("collects only local images that the map shows with formatting", () => {
    const map = {
      messages: [{ text: "![a](a.png) `![no](code.png)`", context: "![r](https://x.com/r.png)", options: ["![b](/tmp/b.png) B"], answer: { text: "![c](c.png)" } }],
      nodes: [
        { kind: "run", text: "echo '![x](x.png)'", summary: "![y](y.png)", segments: [] },
        { kind: "agent", text: "do", summary: "![d](d.png)", segments: [] },
      ],
    } as unknown as MapData;
    expect([...mapImages(map)]).toEqual(["a.png", "/tmp/b.png", "c.png", "d.png"]);
  });
});
