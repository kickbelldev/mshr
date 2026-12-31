import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginRun, deriveState, gcStore, installPlan, runWorker, Store } from "@mshr/core";
import "./index.js";
import { amendWork, listWorks, newWorkId, readWork, saveWork, workDir, workGraph, workIdOf } from "./works.js";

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
  expect(amendWork(old.id, { project: "shop" })).toEqual({ ...old, project: "shop" });
  expect(amendWork(old.id, { project: undefined })).toEqual(old);
  expect(readdirSync(workDir(old.id)).sort()).toEqual(["lead.jsonl", "work.json"]);
  expect(amendWork("20260101000000-ffff", { project: "shop" })).toBeUndefined();
});

it("keeps the name and the archive mark the user gave it", () => {
  const { id } = work([folder("api")]);
  amendWork(id, { title: "로그인", archived: true });
  expect(readWork(id)).toMatchObject({ title: "로그인", archived: true, text: "add login" });
  // 이름을 지우면 원래대로 부른다.
  amendWork(id, { title: "", archived: undefined });
  expect(Object.keys(readWork(id)!)).toEqual(["id", "folders", "text", "at"]);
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

it("starts no agent whose cost it cannot count in a work with a cost limit", async () => {
  const { id } = work([folder("shop")]);
  amendWork(id, { limit: 5 });
  expect(readWork(id)).toMatchObject({ limit: 5 });
  vi.stubEnv("MSHR_GRAPH", workGraph(id));
  const store = Store.init(folder("shop"));
  const run = async () => {
    installPlan(store, { version: 1, runners: { other: { command: "cat > ran.txt" } }, nodes: { test: { run: "echo ok" }, write: { agent: "write it", runner: "other" } } }, "a.yaml");
    beginRun(store);
    await runWorker(store);
    return Object.fromEntries([...deriveState(store.events()).nodes].map(([node, { status, summary }]) => [node, `${status}: ${summary}`]));
  };
  expect(await run()).toMatchObject({ test: expect.stringMatching(/^succeeded/), write: expect.stringMatching(/^failed: not started: the user set a cost limit.*runner: host$/) });
  expect(existsSync(join(dir, "shop/ran.txt"))).toBe(false);
  amendWork(id, { limit: undefined });
  await run();
  expect(existsSync(join(dir, "shop/ran.txt"))).toBe(true);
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

it("keeps gc from cleaning a shared folder while another work there cannot be read", () => {
  const api = folder("api");
  execFileSync("git", ["init", "-q"], { cwd: api });
  const [a, b] = [work([api]), work([api])].map(({ id }) => {
    vi.stubEnv("MSHR_GRAPH", workGraph(id));
    return Store.init(api);
  });
  expect(() => gcStore(a!)).not.toThrow();
  writeFileSync(join(b!.dir, "members.json"), "{");
  expect(() => gcStore(a!)).toThrow();
});
