import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Shown } from "./changes.js";
import { kindOf } from "../../lib/kinds.js";
import { keepResults, plainName } from "./save.js";

let home: string, from: string, to: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-save-")));
  [from, to] = [join(home, "results"), join(home, "문서")];
  mkdirSync(to);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const made = (path: string, text: string, extra: Partial<Shown> = {}): Shown => {
  const at = join(from, path);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, text);
  return { path, at, name: basename(path), dir: dirname(path) === "." ? "" : dirname(path), how: "added", added: 1, removed: 0, binary: false, key: "", kind: kindOf(path, true), by: [], ...extra };
};
const read = (path: string) => readFileSync(join(to, path), "utf8");

describe("keepResults", () => {
  it("saves a single result as it is, next to a file of the same name", async () => {
    writeFileSync(join(to, "보고서.md"), "내가 쓴 것");
    const files = [made("보고서.md", "결과"), made("notes/메모.md", "메모", { step: true })];
    expect(await keepResults("비교", files, to, false)).toBe(join(to, "보고서 2.md"));
    expect([read("보고서.md"), read("보고서 2.md")]).toEqual(["내가 쓴 것", "결과"]);
  });

  it("puts several in a folder named after the work, with the pictures they show", async () => {
    const files = [
      made("보고서.md", "![그림](charts/%EA%B0%80%EA%B2%A9.png)\n![밖](../../etc/hosts)"), made("표.csv", "a,b"),
      made("charts/가격.png", "png", { step: true }), made("charts/안 쓴 것.png", "png", { step: true }), made("지운 것.md", "", { how: "deleted" }),
    ];
    const place = await keepResults("도구: 비교/추천", files, to, false);
    expect(place).toBe(join(to, "도구 비교 추천"));
    expect(["보고서.md", "표.csv", "charts/가격.png", "charts/안 쓴 것.png", "지운 것.md"].map((path) => existsSync(join(place, path)))).toEqual([true, true, true, false, false]);
    expect(await keepResults("도구: 비교/추천", files, to, true)).toBe(join(to, "도구 비교 추천 2"));
    expect(existsSync(join(to, "도구 비교 추천 2/charts/안 쓴 것.png"))).toBe(true);
  });

  it("does not follow links, and says why when there is nothing or nowhere to save", async () => {
    const file = made("비밀.md", "");
    rmSync(file.at);
    writeFileSync(join(home, "secret"), "비밀");
    symlinkSync(join(home, "secret"), file.at);
    await expect(keepResults("x", [file], to, true)).rejects.toThrow("nothing to save");
    await expect(keepResults("x", [made("a.md", "")], join(home, "없음"), true)).rejects.toThrow("no longer there");
  });
});

it("makes a folder name out of any title", () => {
  expect([plainName("  ../a\\b:c?  "), plainName("..."), [...plainName("가".repeat(99))].length]).toEqual(["a b c", "Results", 60]);
});
