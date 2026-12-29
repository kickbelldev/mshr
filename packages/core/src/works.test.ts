import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PRESET_RUNNERS, launchOf } from "./runners.js";
import { Store } from "./store.js";
import { listWorks, moveWork, newWorkId, readWork, saveWork, workDir, workGraph, workIdOf } from "./works.js";

let dir: string;
const folder = (path: string) => (mkdirSync(join(dir, path), { recursive: true }), join(dir, path));
const work = (folders: string[], at = Date.now()) => saveWork({ id: newWorkId(new Date(at)), folders, text: "add login", at });
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-works-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
  vi.stubEnv("MSHR_ROOT", "");
  vi.stubEnv("MSHR_GRAPH", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("moves between projects by changing one value, newest work first", () => {
  const api = folder("api");
  const [old, now] = [work([api], Date.UTC(2026, 0, 1)), work([api], Date.UTC(2026, 0, 2))];
  expect(listWorks().map((w) => w.id)).toEqual([now.id, old.id]);
  expect(listWorks(1)).toEqual([now]);
  writeFileSync(join(workDir(old.id), "lead.jsonl"), "talk");
  expect(moveWork(old.id, "shop")).toEqual({ ...old, project: "shop" });
  expect(moveWork(old.id, undefined)).toEqual(old);
  expect(readdirSync(workDir(old.id)).sort()).toEqual(["lead.jsonl", "work.json"]);
  expect(moveWork("20260101000000-ffff", "shop")).toBeUndefined();
});

it("does not take a name the user gave a graph for a work", () => {
  expect(workIdOf(workGraph("20260101000000-ab12"))).toBe("20260101000000-ab12");
  for (const name of [undefined, "", "@me", "20260101000000-ab12", "@20260101000000-ab12/../x"]) expect(workIdOf(name)).toBeUndefined();
  expect(() => workDir("../x")).toThrow("invalid work id");
});

it("keeps the graph of a work in its own folder, wherever it is called from", () => {
  const [api, web] = [folder("api"), folder("web")];
  const { id } = work([api, web]);
  vi.stubEnv("MSHR_GRAPH", workGraph(id));
  expect(Store.find(web)).toBeNull();
  const made = Store.init(web);
  expect(made).toMatchObject({ root: api, dir: workDir(id), graph: `@${id}` });
  expect(Store.find(web)).toMatchObject({ root: api, dir: workDir(id) });
  expect(Store.open(dir, `@${id}`)).toMatchObject({ root: api });
  // 저장소에는 Git이 무시하는 잠금 자리만 생긴다.
  expect(readdirSync(join(api, ".mshr"))).toEqual([".gitignore"]);
  expect(Store.has(api)).toBe(false);
});

it("refuses a work that is gone instead of starting a graph elsewhere", () => {
  vi.stubEnv("MSHR_GRAPH", "@20260101000000-ffff");
  expect(() => Store.init(folder("api"))).toThrow("no work @20260101000000-ffff");
  expect([existsSync(join(dir, "api/.mshr")), existsSync(join(dir, "state/works"))]).toEqual([false, false]);
});

it("shares the tree lock with the graphs of the project around its folder", () => {
  const repo = folder("repo");
  const cli = Store.init(repo);
  const { id } = work([folder("repo/packages/web")]);
  vi.stubEnv("MSHR_GRAPH", workGraph(id));
  Store.init(repo).withTreeLock(() => expect(existsSync(join(repo, ".mshr/tree.lock"))).toBe(true));
  expect(existsSync(join(repo, "packages/web/.mshr"))).toBe(false);
  expect(cli.root).toBe(repo);
});

it("opens the work's folder to the built-in runners, and leaves custom ones alone", () => {
  const runner = (name: string) => ({ name, command: PRESET_RUNNERS[name]!.command });
  expect(launchOf(runner("claude"), false)).toBe(PRESET_RUNNERS.claude!.command);
  expect(launchOf(runner("claude"), true)).toMatch(/^claude --add-dir "\$MSHR_DIR" -p /);
  expect(launchOf(runner("codex"), true)).toContain('--add-dir "$MSHR_DIR"');
  // 로그인 셸이면 사용자가 전에 깐 msh가 먼저 잡힌다. 캐시 키가 되는 명령에는 넣지 않는다.
  for (const away of [false, true]) expect(launchOf(runner("codex"), away)).toMatch(/^codex exec -c allow_login_shell=false /);
  expect(PRESET_RUNNERS.codex!.command).not.toContain("allow_login_shell");
  expect(launchOf({ name: "claude", command: "my-claude" }, true)).toBe("my-claude");
});
