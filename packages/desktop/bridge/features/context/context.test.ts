import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openContext, saveProject, saveWork, workDir, type Project } from "@mshr/project";
import { closeSpan, handedOf, leftBy, openSpan, plainly, swapFile, type Span } from "../../entities/context/span.js";
import { ClaudeLead } from "../../entities/agent/claude-steps.js";
import { CodexLead } from "../../entities/agent/codex-steps.js";
import { drop, folderOf, foundIn, jot, noteOf } from "./project-page.js";

let home: string, dir: string, project: Project;
const env = { ...process.env };
const put = (path: string, text: string) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
const get = (path: string) => readFileSync(join(dir, path), "utf8");
const none = () => new Set<string>();
const begin = async (was?: Span) => (await openSpan(project, was, env))!;
const end = async (span: Span, others: Span[] = []) => (await closeSpan("20260101000000-0001", span, others, env))!;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-context-")));
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
  project = saveProject({ name: "쇼핑몰", folders: [] })!;
  dir = openContext(project);
  put("memory/할인 계산.md", "# 할인 계산\n\n- 순서는 상품 할인, 배송비.\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("hands over what a work changed in the folder, and puts one file back and forth", async () => {
  const span = await begin();
  put("memory/쿠폰 사용.md", "# 쿠폰 사용\n\n- **한 주문에** 하나만 쓴다. [[할인 계산|계산]]\n");
  put("memory/할인 계산.md", "# 할인 계산\n\n- 순서는 상품 할인, [[쿠폰 사용]], 배송비.\n");
  put(".obsidian/app.json", "{}");
  expect(await handedOf(span, none, env)).toEqual([]);
  const done = await end(span);
  const seen = async () => (await handedOf(done, none, env)).map(({ name, how, text, state }) => [name, how, text, state]);
  expect(await seen()).toEqual([
    ["쿠폰 사용", "added", "한 주문에 하나만 쓴다. 계산", "given"],
    ["할인 계산", "changed", "순서는 상품 할인, 쿠폰 사용, 배송비.", "given"],
  ]);
  expect(await leftBy(done, "memory/할인 계산.md", env)).toBe(true);

  await swapFile(done, "memory/쿠폰 사용.md", env);
  await swapFile(done, "memory/할인 계산.md", env);
  expect(existsSync(join(dir, "memory/쿠폰 사용.md"))).toBe(false);
  expect(get("memory/할인 계산.md")).toBe("# 할인 계산\n\n- 순서는 상품 할인, 배송비.\n");
  expect((await seen()).map((one) => one[3])).toEqual(["back", "back"]);
  await swapFile(done, "memory/쿠폰 사용.md", env);
  expect((await seen()).map((one) => one[3])).toEqual(["given", "back"]);

  put("memory/쿠폰 사용.md", "두 개까지 쓴다.\n");
  expect((await seen())[0]![3]).toBe("moved");
  expect(await leftBy(done, "memory/쿠폰 사용.md", env)).toBe(false);
  await expect(swapFile(done, "memory/쿠폰 사용.md", env)).rejects.toThrow("쿠폰 사용");
  expect(get("memory/쿠폰 사용.md")).toBe("두 개까지 쓴다.\n");
  // 사용자의 폴더에는 저장소가 생기지 않는다.
  expect(existsSync(join(dir, ".git"))).toBe(false);
});

it("leaves out what others changed while the work rested, and keeps what it had changed before", async () => {
  const first = await end(await (async () => { const span = await begin(); put("memory/가.md", "가"); put("memory/나.md", "나"); return span; })());
  put("memory/나.md", "사용자가 고친 나");
  put("memory/다.md", "사용자가 쓴 다");
  const again = await begin(first);
  put("memory/라.md", "라");
  expect((await handedOf(await end(again), none, env)).map(({ name, how }) => [name, how])).toEqual([["가", "added"], ["라", "added"]]);
});

it("shows only the files its own agents wrote when another work ran at the same time", async () => {
  const [one, two] = [await begin(), await begin()];
  put("memory/가.md", "가");
  put("memory/나.md", "나");
  const done = await end(one, [two]);
  expect(done.shared).toBe(true);
  expect((await handedOf(done, () => new Set([join(dir, "memory/가.md")]), env)).map(({ name }) => name)).toEqual(["가"]);
  expect((await end(two, [{ ...one, until: two.from - 1 }])).shared).toBeUndefined();
});

it("knows the files the lead wrote itself", () => {
  const id = "20260101000000-0002";
  saveWork({ id, folders: [home], text: "", at: 1 });
  const [claude, codex] = [join(workDir(id), "claude.jsonl"), join(workDir(id), "codex.jsonl")];
  const lines = (path: string, events: object[]) => writeFileSync(path, events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  lines(claude, [
    { type: "system", subtype: "init", cwd: home },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Write", input: { file_path: join(dir, "a.md"), content: "a" } }, { type: "tool_use", id: "2", name: "Bash", input: { command: `echo b > "${join(dir, "b.md")}"` } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }, { type: "tool_result", tool_use_id: "2", content: "" }] } },
  ]);
  lines(codex, [
    { type: "item.completed", item: { type: "file_change", status: "completed", changes: [{ path: join(dir, "a.md"), kind: "add" }] } },
    { type: "item.completed", item: { type: "command_execution", command: `bash -lc 'echo b > "${join(dir, "b.md")}"'` } },
  ]);
  const folders = [{ path: home, label: "" }];
  for (const lead of [new ClaudeLead(claude, folders), new CodexLead(codex, home, folders)]) expect([...lead.own()].sort()).toEqual([join(dir, "a.md"), join(dir, "b.md")]);
});

it("draws a note with its links and the notes that lead to it", async () => {
  put("AGENTS.md", "- 가격은 서버에서 계산한다. [[할인 계산]]\n- 그림은 [[브랜드]] 폴더\n");
  put("브랜드/로고.svg", "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='20'/>");
  put("memory/할인 계산.md", "순서는 [[쿠폰 *사용*]]. `[[코드]]` [[AGENTS.md|규칙 (꼭)]]\n");
  const folder = folderOf("p", dir);
  expect(folder.files.map(({ path, name, kind }) => [path, name, kind])).toEqual([["AGENTS.md", "AGENTS.md", "doc"], ["memory/할인 계산.md", "할인 계산", "doc"], ["브랜드/로고.svg", "로고.svg", "image"]]);
  expect(folder.folders).toEqual(["memory", "브랜드"]);
  const note = (await noteOf("p", dir, "memory/할인 계산.md", async () => "쿠폰 기능"))!;
  expect(note.page.blocks![0]!.runs.filter(({ note, link, code }) => note || link || code)).toEqual([
    { text: "쿠폰 *사용*", note: "쿠폰 *사용*", missing: true }, { text: "[[코드]]", code: true }, { text: "규칙 (꼭)", note: "AGENTS.md" },
  ]);
  expect(note).toMatchObject({ name: "할인 계산", work: "쿠폰 기능", rules: false, back: [{ path: "AGENTS.md", line: [{ text: "가격은 서버에서 계산한다. " }, { text: "할인 계산", note: "memory/할인 계산.md" }] }] });
  expect((await noteOf("p", dir, "AGENTS.md", async () => null))!.page.blocks![1]!.runs[1]).toEqual({ text: "브랜드", note: "브랜드" });
  expect((await noteOf("p", dir, "브랜드/로고.svg", async () => null))!).toMatchObject({ text: null, page: { pictures: [{ width: 10, height: 20 }] } });
  expect(await noteOf("p", dir, "없는.md", async () => null)).toBeUndefined();
  expect(foundIn(dir, "서버").hits).toEqual([{ path: "AGENTS.md", name: "AGENTS.md", kind: "doc", line: "가격은 서버에서 계산한다. 할인 계산" }]);
  expect(foundIn(dir, "할인").hits.at(-1)!.line).toBe("…계산한다. 할인 계산");
});

it("follows ordinary links to files in the folder", async () => {
  put("AGENTS.md", "규칙\n");
  put("memory/할인 계산.md", "순서\n");
  put("memory/차례.md", "[할인](할인%20계산.md) [규칙](../AGENTS.md#지킬-것) [밖](../../밖.md) [웹](https://example.com/)\n");
  expect((await noteOf("p", dir, "memory/차례.md", async () => null))!.page.blocks![0]!.runs.filter(({ text }) => text.trim())).toEqual([
    { text: "할인", note: "memory/할인 계산.md" }, { text: "규칙", note: "AGENTS.md" }, { text: "밖" }, { text: "웹", link: "https://example.com/" },
  ]);
});

it("writes and renames a note, and does not write over what an agent wrote meanwhile", () => {
  put("AGENTS.md", "[[할인 계산]]");
  expect(jot(dir, { path: null, name: "새 노트", text: "글", was: null })).toEqual({ ok: true, path: "memory/새 노트.md" });
  expect(jot(dir, { path: null, name: "새 노트", text: "글", was: null })).toMatchObject({ ok: false, note: expect.stringContaining("새 노트") });
  expect(jot(dir, { path: null, name: "a/b", text: "글", was: null })).toMatchObject({ ok: false });
  const was = get("memory/할인 계산.md");
  put("memory/할인 계산.md", "에이전트가 고침");
  expect(jot(dir, { path: "memory/할인 계산.md", name: "할인과 적립", text: "내 글", was })).toMatchObject({ ok: false, now: "에이전트가 고침" });
  expect(jot(dir, { path: "memory/할인 계산.md", name: "할인과 적립", text: "# 할인 계산\n내 글", was: "에이전트가 고침" })).toEqual({ ok: true, path: "memory/할인과 적립.md" });
  expect([get("memory/할인과 적립.md"), get("AGENTS.md")]).toEqual(["# 할인과 적립\n내 글\n", "[[할인과 적립]]"]);
  expect(jot(dir, { path: "AGENTS.md", name: "AGENTS.md", text: "규칙", was: "[[할인과 적립]]" })).toEqual({ ok: true, path: "AGENTS.md" });
});

it("copies in what the user drops", () => {
  mkdirSync(join(home, "브랜드"));
  writeFileSync(join(home, "브랜드/색.md"), "파랑");
  expect(drop(dir, [join(home, "브랜드")], "")).toBe("브랜드/색.md");
  expect(plainly("1. [ ] `코드` [[a|b]]")).toBe("코드 b");
});

/** 앱(src/features/context/wire.rs)도 이 파일을 읽어, 두 쪽이 같은 모양을 쓰는지 본다. */
it("writes what the app reads", async () => {
  const span = await begin();
  put("memory/쿠폰 사용.md", "한 주문에 하나만 쓴다. 차례는 [[할인 계산]]을 따른다.\n");
  put("memory/할인 계산.md", "# 할인 계산\n\n- 순서는 상품 할인, [[쿠폰 사용]], 배송비.\n- 아직 안 정했다. [[적립금]]\n");
  const handed = (await handedOf(await end(span), none, env)).filter(({ how }) => how === "changed");
  const note = await noteOf("p", dir, "memory/할인 계산.md", async () => "쿠폰 기능");
  const jotted = jot(dir, { path: "memory/할인 계산.md", name: "할인 계산", text: "내 글", was: "옛 글" });
  const text = JSON.stringify([{ folder: folderOf("p", dir) }, { note: { ...note, ahead: true } }, { found: foundIn(dir, "순서") }, { jotted }, { handed }], null, 2);
  await expect(text + "\n").toMatchFileSnapshot("context.fixture.json");
});
