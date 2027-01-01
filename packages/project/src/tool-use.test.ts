import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pollWait, Store } from "@mshr/core";
import "./index.js";
import { saveProject } from "./projects.js";
import { answerTool, askToUse, projectTools, revokeTools, toolAsks } from "./tool-use.js";
import { removeWork } from "./work-trees.js";
import { amendWork, newWorkId, readWork, saveWork, workDir, workGraph } from "./works.js";

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-tools-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const SEND = "mcp__gmail__send_message";
const work = (project?: string) => saveWork({ id: newWorkId(), ...(project ? { project } : {}), folders: [dir], text: "보고서를 보내 줘", at: Date.now() });
const use = (id: string, tool = SEND) => askToUse(id, { tool, input: { to: "a@b.c" }, agent: "sub" });
/** 물음이 뜰 때까지 기다린다. */
const asked = (id: string, count = 1) => vi.waitFor(() => {
  const asks = toolAsks(readWork(id)!);
  expect(asks).toHaveLength(count);
  return asks;
});

it("asks, and brings back what the user answered", async () => {
  const one = work();
  const [sent, refused] = [use(one.id), use(one.id)];
  const [first, second] = await asked(one.id, 2);
  expect(first).toMatchObject({ tool: SEND, input: { to: "a@b.c" }, agent: "sub" });
  expect(answerTool(one, first!.id, { allow: "once" })).toBe(true);
  expect(answerTool(one, second!.id, { allow: false, note: "초안만 써 줘" })).toBe(true);
  expect([await sent, await refused]).toContainEqual({ allow: true });
  expect([await sent, await refused]).toContainEqual({ allow: false, note: "초안만 써 줘" });
  // 한 번 허락한 것은 다음에 다시 묻는다.
  void use(one.id);
  const [again] = await asked(one.id);
  expect(answerTool(one, first!.id, { allow: "once" })).toBe(false);
  answerTool(one, again!.id, { allow: "once" });
});

it("stops asking in the work or in the whole project, one tool at a time", async () => {
  const shop = saveProject({ name: "shop", folders: [dir] })!;
  const [one, other] = [work(shop.id), work(shop.id)];
  const waiting = [use(one.id), use(one.id)];
  const [ask] = await asked(one.id, 2);
  answerTool(one, ask!.id, { allow: "work" });
  // 같은 도구를 기다리던 다른 물음도 함께 풀린다.
  expect(await Promise.all(waiting)).toEqual([{ allow: true }, { allow: true }]);
  expect(await use(one.id)).toEqual({ allow: true });
  expect(projectTools(shop)).toEqual([]);

  const elsewhere = use(other.id);
  answerTool(other, (await asked(other.id))[0]!.id, { allow: "project" });
  expect([await elsewhere, await use(work(shop.id).id), projectTools(shop)]).toEqual([{ allow: true }, { allow: true }, [SEND]]);
  const draft = use(other.id, "mcp__gmail__create_draft");
  answerTool(other, (await asked(other.id))[0]!.id, { allow: false, note: "" });
  expect(await draft).toEqual({ allow: false, note: "" });

  revokeTools(shop, [SEND]);
  const again = use(other.id);
  // 묻는 사이 허락한 프로젝트로 옮기면 더 묻지 않는다.
  await asked(other.id);
  const office = saveProject({ name: "office", folders: [] })!;
  writeFileSync(join(office.dir, "tools.json"), JSON.stringify({ allowed: [SEND, "Bash"] }));
  expect(projectTools(office)).toEqual([SEND]);
  amendWork(other.id, { project: office.id });
  expect(await again).toEqual({ allow: true });
});

it("forgets a question once nobody waits for its answer", async () => {
  const one = work();
  const folder = join(dir, "state/tools", one.id);
  mkdirSync(folder, { recursive: true });
  const dead = "00000000-0000-0000-0000-000000000000";
  writeFileSync(join(folder, `${dead}.json`), JSON.stringify({ tool: SEND, input: {}, at: 1, process: { pid: process.pid, started: "long ago" } }));
  expect(toolAsks(one)).toEqual([]);
  expect(answerTool(one, dead, { allow: "once" })).toBe(false);
  let alive = true;
  const asking = askToUse(one.id, { tool: SEND, input: {} }, () => alive);
  await asked(one.id);
  alive = false;
  expect(await asking).toBeUndefined();
  expect(readdirSync(folder)).toEqual([]);
});

it("lets the lead know who waits for the user, through the work's own graph", async () => {
  const one = work();
  vi.stubEnv("MSHR_GRAPH", workGraph(one.id));
  const store = Store.init(dir);
  expect(pollWait(store, 0, 0)?.askingToUse).toEqual([]);
  const asking = askToUse(one.id, { tool: SEND, input: {}, node: "mail" });
  const [ask] = await asked(one.id);
  expect(pollWait(store, 0, 0)?.askingToUse).toEqual([{ tool: SEND, node: "mail" }]);
  answerTool(one, ask!.id, { allow: "once" });
  await asking;
});

it("has nothing to say about other tools and unknown works, and leaves with its work", async () => {
  const one = work();
  expect(await use("20270101000000-abcd")).toBeUndefined();
  expect(await use(one.id, "Bash")).toBeUndefined();
  const asking = use(one.id);
  await asked(one.id);
  await removeWork(one, process.env);
  expect(await asking).toBeUndefined();
  expect(() => readdirSync(workDir(one.id))).toThrow();
  expect(readdirSync(join(dir, "state/tools"))).toEqual([]);
});
