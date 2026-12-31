import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildPrompt, Store } from "@mshr/core";
import { addFiles, contextDir, filesIn, openContext, searchContext, textIn, writeText } from "./context.js";
import { briefOf } from "./index.js";
import { backlinksOf, linksIn, renameFile, targetsOf } from "./links.js";
import { projectHere, removeProject, saveProject } from "./projects.js";
import { newWorkId, saveWork, workGraph } from "./works.js";

let home: string;
let dir: string;
const put = (path: string, text: string) => (mkdirSync(dirname(join(dir, path)), { recursive: true }), writeFileSync(join(dir, path), text));
const get = (path: string) => readFileSync(join(dir, path), "utf8");
const paths = () => filesIn(dir).map((file) => file.path);
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-context-")));
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
  dir = openContext({ dir: join(home, "project") });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("makes the folder with the project, and leaves it when something was written in it", () => {
  const [one, two] = [saveProject({ name: "one", folders: [] })!, saveProject({ name: "two", folders: [] })!];
  expect(filesIn(contextDir(one)).map((file) => file.path)).toEqual(["AGENTS.md"]);
  writeFileSync(join(contextDir(two), "memory", "x.md"), "keep");
  removeProject(one.id);
  removeProject(two.id);
  expect([existsSync(one.dir), existsSync(join(contextDir(two), "memory", "x.md"))]).toEqual([false, true]);
});

it("lists plain files only, and never leaves the folder", () => {
  writeFileSync(join(home, "secret.md"), "secret");
  put("memory/쿠폰.md", "하나만");
  put(".obsidian/app.json", "{}");
  symlinkSync(join(home, "secret.md"), join(dir, "link.md"));
  symlinkSync(home, join(dir, "out"));
  expect(paths()).toEqual(["AGENTS.md", "memory/쿠폰.md"]);
  for (const path of ["../secret.md", "/etc/passwd", "out/secret.md", "link.md", ".obsidian/app.json", "memory/../../secret.md"]) expect([path, textIn(dir, path)]).toEqual([path, undefined]);
  expect(() => writeText(dir, "out/new.md", "x", null)).toThrow(/outside/);
  expect(() => writeText(dir, "../new.md", "x", null)).toThrow();
});

it("does not write over what someone else changed meanwhile", () => {
  expect(writeText(dir, "memory/a.md", "one", null)).toBe(true);
  put("memory/a.md", "two");
  expect([writeText(dir, "memory/a.md", "mine", "one"), get("memory/a.md")]).toEqual([false, "two"]);
  expect([writeText(dir, "memory/a.md", "mine", "two"), get("memory/a.md")]).toEqual([true, "mine"]);
  expect(writeText(dir, "memory/a.md", "new", null)).toBe(false);
});

it("copies files in without replacing any", () => {
  mkdirSync(join(home, "brand/.git"), { recursive: true });
  writeFileSync(join(home, "brand/logo.svg"), "<svg/>");
  writeFileSync(join(home, "policy.pdf"), "pdf");
  expect(addFiles(dir, [join(home, "brand"), join(home, "policy.pdf")])).toEqual(["brand", "policy.pdf"]);
  expect(addFiles(dir, [join(home, "policy.pdf")])).toEqual(["policy 2.pdf"]);
  expect(paths()).toEqual(["AGENTS.md", "brand/logo.svg", "policy 2.pdf", "policy.pdf"]);
  expect(existsSync(join(dir, "brand/.git"))).toBe(false);
});

it("reads links the way Obsidian does, and not the ones in code", () => {
  const text = "[[a]] ![[그림.png]] [[b#제목|보일 말]] | [[c\\|표 안]] `[[no]]`\n```\n[[no]]\n```\n[[#여기]] [[d]]";
  expect(linksIn(text).map(({ target, rest, label }) => [target, rest, label])).toEqual([["a", "", "a"], ["그림.png", "", "그림.png"], ["b", "#제목|보일 말", "보일 말"], ["c", "\\|표 안", "표 안"], ["d", "", "d"]]);
  for (const { start, end } of linksIn(text)) expect(text.slice(start, end)).toMatch(/^\[\[.*\]\]$/);
});

it("finds what a file links to and what links to it", () => {
  put("memory/할인 계산.md", "먼저 [[쿠폰 사용]], 근거는 [[할인 정책.pdf]], 나중에 [[적립금]]");
  put("memory/쿠폰 사용.md".normalize("NFD"), "하나만 쓴다.\n- 차례는 [[memory/할인 계산]]을 따른다.");
  put("할인 정책.pdf", "pdf");
  put("AGENTS.md", "[[할인 계산]] [[할인 계산]]");
  const [coupon] = paths().filter((path) => path.normalize("NFC").includes("쿠폰"));
  expect(targetsOf(dir, get("memory/할인 계산.md"))).toEqual([{ target: "쿠폰 사용", path: coupon }, { target: "할인 정책.pdf", path: "할인 정책.pdf" }, { target: "적립금" }]);
  expect(backlinksOf(dir, "memory/할인 계산.md")).toEqual([{ path: "AGENTS.md", line: "[[할인 계산]] [[할인 계산]]" }, { path: coupon, line: "- 차례는 [[memory/할인 계산]]을 따른다." }]);
  expect(backlinksOf(dir, "할인 정책.pdf")).toHaveLength(1);
});

it("changes the links along with the name, and keeps every link pointing where it did", () => {
  put("memory/a.md", "나 [[a]]");
  put("memory/b.md", "[[a]] [[memory/a.md#x|말]] [[A]] `[[a]]` [[c]]");
  put("c.md", "[[b]]");
  expect(renameFile(dir, "memory/a.md", "memory/새 이름.md")).toBe(4);
  expect([get("memory/새 이름.md"), get("memory/b.md")]).toEqual(["나 [[새 이름]]", "[[새 이름]] [[memory/새 이름.md#x|말]] [[새 이름]] `[[a]]` [[c]]"]);
  // 같은 이름이 이미 다른 곳에 있으면 경로로 적는다. 얕은 곳의 것이 이름을 갖는다.
  put("memory/d.md", "[[b]]");
  expect(renameFile(dir, "memory/b.md", "memory/c.md")).toBe(2);
  expect([get("c.md"), get("memory/d.md"), get("memory/c.md")]).toEqual(["[[memory/c]]", "[[memory/c]]", expect.stringContaining("[[c]]")]);
  // 옮긴 것이 이름을 가로채면, 원래 가리키던 것을 경로로 적는다.
  put("deep/e/n.md", "");
  put("x.md", "[[n]]");
  put("m.md", "");
  expect(renameFile(dir, "m.md", "n.md")).toBe(1);
  expect(get("x.md")).toBe("[[deep/e/n]]");
  expect(() => renameFile(dir, "x.md", "n.md")).toThrow(/already there/);
});

it("searches names first, then the text", () => {
  put("memory/쿠폰.md", "하나만");
  put("memory/할인.md", "# 할인\n쿠폰 다음에 뺀다");
  put("쿠폰.bin", "\0");
  expect(searchContext(dir, " 쿠폰 ")).toEqual([{ path: "memory/쿠폰.md" }, { path: "쿠폰.bin" }, { path: "memory/할인.md", line: "쿠폰 다음에 뺀다" }]);
  expect(searchContext(dir, " ")).toEqual([]);
});

it("tells every agent of the project where the folder is and what AGENTS.md says, but not what the notes say", () => {
  put("AGENTS.md", "존댓말로 쓴다.");
  put("memory/쿠폰.md", "비밀 할인율");
  const brief = briefOf({ name: "쇼핑몰", dir: join(home, "project") }).join("\n");
  expect(brief).toContain(dir);
  expect(brief).toContain("존댓말로 쓴다.");
  expect(brief).not.toContain("비밀 할인율");
  expect(buildPrompt({ id: "a", instruction: "x", upstream: [], shared: briefOf({ name: "쇼핑몰", dir: join(home, "project") }) })).toContain("## What this project shares");
});

it("follows the project the work belongs to, and the folder when it belongs to none", () => {
  const repo = join(home, "repo");
  mkdirSync(repo);
  const [near, own] = [saveProject({ name: "near", folders: [repo] })!, saveProject({ name: "own", folders: [] })!];
  const work = saveWork({ id: newWorkId(), project: own.id, folders: [repo], text: "", at: 1 });
  expect(projectHere(repo, undefined)?.id).toBe(near.id);
  vi.stubEnv("MSHR_GRAPH", workGraph(work.id));
  const store = Store.init(repo);
  expect(projectHere(store.root, store.graph)?.id).toBe(own.id);
  expect(projectHere(home, undefined)).toBeUndefined();
});
