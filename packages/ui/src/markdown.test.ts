import type { MapData } from "@mshr/core";
import type { Tokens } from "marked";
import { describe, expect, it } from "vitest";

import { mapImages, parseMarkdown, plainText } from "./markdown.js";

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
