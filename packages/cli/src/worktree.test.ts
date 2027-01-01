import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newWorkId, readWork, saveWork, workGraph, worktreeAsk, type Work } from "@mshr/project";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let home: string, shop: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-worktree-")));
  shop = join(home, "shop");
  mkdirSync(shop);
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
const repo = () => execFileSync("sh", ["-c", "git init -q && git -c user.name=t -c user.email=t@localhost commit -q --allow-empty -m first"], { cwd: shop });
const work = (more: Partial<Work> = {}) => saveWork({ id: newWorkId(), folders: [shop], text: "쿠폰", at: 1, apart: "auto", ...more }).id;
const msh = (id: string | undefined, ...args: string[]) => {
  const env = { ...process.env, MSHR_ROOT: "", MSHR_GRAPH: id ? workGraph(id) : "", MSHR_SESSION: "", MSHR_MEMBER: "", MSHR_PROMPT_FILE: "" };
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd: shop, env, encoding: "utf8" });
  return { status, text: stdout + stderr };
};

it("notes the lead's wish for the app, before or after the plan", () => {
  repo();
  const id = work();
  expect(msh(id, "worktree", "크게", "고쳐요")).toMatchObject({ status: 0, text: expect.stringContaining("end your turn") });
  expect(worktreeAsk(readWork(id)!)).toEqual({ why: "크게 고쳐요" });
  // 앱이 옮기고 나면 부탁은 끝난 것이다.
  saveWork({ ...readWork(id)!, trees: [{ repo: shop, path: join(home, "tree"), synced: "0" }] });
  expect(worktreeAsk(readWork(id)!)).toBeUndefined();
  expect(msh(id, "worktree", "또").text).toContain("already in its own worktree");
});

it("does not move while a step is being worked on in the user's folder", () => {
  repo();
  const id = work();
  writeFileSync(join(home, "graph.yaml"), "version: 1\nnodes:\n  a:\n    agent: do it\n");
  expect(msh(id, "plan", join(home, "graph.yaml")).status).toBe(0);
  expect(msh(id, "run").status).toBe(0);
  expect(msh(id, "wait", "--timeout", "10").status).toBe(0);
  expect(msh(id, "next", "a").text).toContain("--claim");
  expect(msh(id, "worktree", "크게")).toMatchObject({ status: 2, text: expect.stringContaining("user's folder: a.") });
  expect(worktreeAsk(readWork(id)!)).toBeUndefined();
  expect(msh(id, "release", "a").status).toBe(0);
  expect(msh(id, "worktree", "크게").status).toBe(0);
});

it("says why it cannot", () => {
  const id = work();
  expect(msh(id, "worktree", "크게").text).toContain("needs a Git repository");
  repo();
  expect(msh(id, "worktree").text).toContain("say why");
  expect(msh(work({ apart: undefined }), "worktree", "크게").text).toContain("the user chose");
  expect(msh(undefined, "worktree", "크게").text).toContain("started in the mshr app");
});
