import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listProjects, projectOfGraph, projectsOf, removeProject, saveProject, setupOf } from "./projects.js";
import { amendWork, newWorkId, saveWork, workGraph } from "./works.js";

let dir: string;
const folder = (path: string) => (mkdirSync(join(dir, path), { recursive: true }), join(dir, path));
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-projects-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("keeps a name and several folders, and leaves the folders alone", () => {
  expect(listProjects()).toEqual([]);
  const [api, web] = [folder("api"), folder("web")];
  symlinkSync(web, join(dir, "link"));
  const shop = saveProject({ name: " shop ", folders: [api, join(dir, "link"), web] })!;
  expect(shop).toMatchObject({ name: "shop", folders: [api, web], dir: join(dir, "state/projects", shop.id) });
  expect(saveProject({ id: shop.id, name: "가게", folders: [web] })).toMatchObject({ id: shop.id, at: shop.at });
  expect(listProjects()).toEqual([{ ...shop, name: "가게", folders: [web] }]);
  removeProject(shop.id);
  expect([listProjects(), existsSync(shop.dir), existsSync(web)]).toEqual([[], false, true]);
  // 지운 프로젝트를 다시 살리지 않고, 프로젝트의 폴더 밖은 가리킬 수 없다.
  expect(saveProject({ id: shop.id, name: "x", folders: [] })).toBeUndefined();
  expect(saveProject({ id: "../x", name: "x", folders: [] })).toBeUndefined();
});

it("keeps a setup command for each folder, and gives it to the work's copies only", () => {
  const [api, web, notes] = [folder("api"), folder("web"), folder("notes")];
  const shop = saveProject({ name: "shop", folders: [api, web, notes], setup: { [api]: " pnpm install ", [web]: "npm ci", [notes]: " ", "/gone": "rm -rf /" } })!;
  expect(shop.setup).toEqual({ [api]: "pnpm install", [web]: "npm ci" });
  // 이름만 고쳐도 남고, 뺀 폴더의 것은 없어진다.
  expect(saveProject({ id: shop.id, name: "가게", folders: [api, notes] })?.setup).toEqual({ [api]: "pnpm install" });
  expect(saveProject({ id: shop.id, name: "가게", folders: [api, web], setup: { [api]: "make deps", [web]: "npm ci" } })?.setup).toEqual({ [api]: "make deps", [web]: "npm ci" });

  const work = saveWork({ id: newWorkId(), project: shop.id, folders: [api, web], text: "", at: 1 });
  const trees = [{ repo: api, path: "/copy/api", synced: "" }];
  expect(setupOf(work)).toEqual([]);
  expect(setupOf({ ...work, trees })).toEqual([{ cwd: "/copy/api", command: "make deps" }]);
  expect([setupOf({ ...work, trees, project: undefined }), setupOf({ ...work, trees, project: "../x" })]).toEqual([[], []]);
});

it("keeps what else is in the project's folder when it is removed", () => {
  const { id, dir: home } = saveProject({ name: "a", folders: [] })!;
  mkdirSync(join(home, ".agents/skills/pdf"), { recursive: true });
  removeProject(id);
  expect([listProjects(), existsSync(join(home, ".agents/skills/pdf"))]).toEqual([[], true]);
});

it("skips a project file it cannot read", () => {
  saveProject({ name: "a", folders: [] });
  mkdirSync(join(dir, "state/projects/broken"));
  writeFileSync(join(dir, "state/projects/broken/project.json"), "{");
  expect(listProjects().map((p) => p.name)).toEqual(["a"]);
});

it("finds every project a folder belongs to, the closest first", () => {
  const [mono, app, other] = [folder("mono"), folder("mono/packages/app"), folder("monorail")];
  const wide = saveProject({ name: "wide", folders: [mono] })!;
  const narrow = saveProject({ name: "narrow", folders: [app] })!;
  const names = (path: string) => projectsOf(path).map((p) => p.name);
  expect([names(app), names(mono), names(other)]).toEqual([["narrow", "wide"], ["wide"], []]);
  // 그래프는 위쪽 .mshr/에 있으므로, 하위 폴더만 등록한 프로젝트에도 그 폴더의 일로 보인다.
  mkdirSync(join(mono, ".mshr"));
  expect(names(mono)).toEqual(["wide", "narrow"]);
  expect([wide.id, narrow.id].every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
});

it("counts another worktree of a registered repository as the same project", () => {
  const [repo, away] = [folder("repo"), join(dir, "away")];
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: repo, stdio: "pipe" });
  mkdirSync(join(repo, "packages/app"), { recursive: true });
  writeFileSync(join(repo, "packages/app/a.txt"), "a\n");
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "one");
  git("worktree", "add", "-q", "--detach", away);
  const names = (path: string) => projectsOf(path).map((p) => p.name);
  expect(names(away)).toEqual([]);
  saveProject({ name: "app", folders: [join(repo, "packages/app")] });
  saveProject({ name: "repo", folders: [repo] });
  expect([names(away), names(join(away, "packages/app"))]).toEqual([["repo"], ["app", "repo"]]);
  saveProject({ name: "away", folders: [away] });
  expect(names(away)).toEqual(["away", "repo"]);
});

it("knows the project a graph was put in, for works of the app and for maps left in the repository", () => {
  const shop = folder("shop");
  const at = Date.now();
  const mine = saveWork({ id: newWorkId(), project: "a", folders: [shop], text: "", at });
  saveWork({ id: newWorkId(), project: "b", folders: [shop], text: "", at, graph: { root: shop, name: "docs" } });
  saveWork({ id: newWorkId(), project: "c", folders: [shop], text: "", at, graph: { root: shop, name: "" } });
  const of = (graph?: string) => projectOfGraph(shop, graph);
  expect([of(workGraph(mine.id)), of("docs"), of(undefined), of("other")]).toEqual(["a", "b", "c", undefined]);
  expect(projectOfGraph(folder("web"), "docs")).toBeUndefined();
  amendWork(mine.id, { project: "b" });
  expect(of(workGraph(mine.id))).toBe("b");
});
