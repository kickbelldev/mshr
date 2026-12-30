import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTrees, type Work } from "@mshr/project";
import { pullsOf } from "../../entities/work/pulls.js";
import { extend, propose, publish } from "./pull-requests.js";

/** gh 대신: 부른 것을 gh.log에 남기고, PR의 번호와 상태는 파일로 정한다. */
const GH = `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const argv = process.argv.slice(2), here = (f) => join(__dirname, f);
appendFileSync(here("gh.log"), JSON.stringify({ argv, body: argv[1] === "create" ? readFileSync(0, "utf8") : undefined }) + "\\n");
if (existsSync(here("down"))) { console.error("could not reach github.com"); process.exit(1); }
if (argv[0] === "repo") console.log(JSON.stringify({ nameWithOwner: "team/shop", defaultBranchRef: { name: "main" } }));
else if (argv[1] === "view") console.log(JSON.stringify({ state: existsSync(here("closed")) ? "CLOSED" : "OPEN" }));
else console.log("Creating pull request\\nhttps://github.com/team/shop/pull/12");
`;

let home: string, repo: string, remote: string, work: Work, env: NodeJS.ProcessEnv;
const git = (at: string, ...args: string[]) => execFileSync("git", args, { cwd: at, encoding: "utf8", env }).trim();
const keep = (trees: Work["trees"]) => { work = { ...work, trees }; };
const asked = () => readFileSync(join(home, "bin/gh.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[]; body?: string });
const edit = (text: string) => writeFileSync(join(work.trees![0]!.path, "a.txt"), text);

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-pull-")));
  for (const dir of ["bin", "shop"]) mkdirSync(join(home, dir));
  writeFileSync(join(home, "bin/gh"), GH);
  chmodSync(join(home, "bin/gh"), 0o755);
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
  env = { ...process.env, PATH: [join(home, "bin"), process.env.PATH].join(delimiter), GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
  [repo, remote] = [join(home, "shop"), join(home, "team/shop.git")];
  git(home, "init", "-q", "--bare", remote);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "1\n2\n3\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "main");
  work = { id: "20260101000000-0001", folders: [repo], text: "", at: 0, trees: await makeTrees("20260101000000-0001", [repo], env) };
  edit("1\n2\n3\n4\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("shows what would be opened before anything leaves this computer", async () => {
  git(repo, "commit", "-q", "--allow-empty", "-m", "mine");
  expect(await propose(work, "Coupon", "보고", env)).toEqual({ about: "team/shop · main ← mshr/coupon", title: "Coupon", body: "보고", notes: ["1 of your own commits on this branch that are not on main yet will be included."] });
  expect(git(repo, "branch", "--list", "mshr/*")).toBe("");
  expect(git(remote, "branch", "--list", "mshr/*")).toBe("");
});

it("opens one, then adds later changes to it on top of what was added there", async () => {
  const { pulls } = await publish(work, { title: "Coupon", body: "보고", draft: true }, env, keep);
  expect(pulls).toEqual([{ label: "#12", url: "https://github.com/team/shop/pull/12" }]);
  expect(asked().at(-1)).toEqual({ argv: ["pr", "create", "--repo", "team/shop", "--base", "main", "--head", "mshr/coupon", "--title", "Coupon", "--body-file", "-", "--draft"], body: "보고" });
  expect(git(remote, "show", "mshr/coupon:a.txt")).toBe("1\n2\n3\n4");
  expect(git(repo, "status", "--porcelain")).toBe("");

  const other = join(home, "other");
  git(home, "clone", "-q", "-b", "mshr/coupon", remote, other);
  writeFileSync(join(other, "b.txt"), "리뷰에서 고침\n");
  git(other, "add", "-A");
  git(other, "commit", "-qm", "review");
  git(other, "push", "-q");
  edit("0\n1\n2\n3\n4\n");
  await extend(work, "맨 앞에 0", env, keep);
  expect(git(remote, "log", "--format=%s", "mshr/coupon").split("\n")).toEqual(["맨 앞에 0", "review", "Coupon", "first"]);
  expect(git(remote, "show", "mshr/coupon:a.txt")).toBe("0\n1\n2\n3\n4");
  expect(git(repo, "rev-parse", "mshr/coupon")).toBe(git(remote, "rev-parse", "mshr/coupon"));
  await expect(extend(work, "x", env, keep)).rejects.toThrow("already has all of this");
});

it("does not make a second branch when only opening it failed", async () => {
  writeFileSync(join(home, "bin/down"), "");
  await expect(publish(work, { title: "Coupon", body: "", draft: false }, env, keep)).rejects.toThrow("could not reach github.com");
  expect(pullsOf(work.trees)).toEqual([]);
  rmSync(join(home, "bin/down"));
  expect((await propose(work, "Coupon", "", env)).about).toBe("team/shop · main ← mshr/coupon");
  await publish(work, { title: "Coupon", body: "", draft: false }, env, keep);
  expect(git(repo, "branch", "--list", "mshr/*").split("\n")).toHaveLength(1);
});

it("lets a new one be made once the old one is closed", async () => {
  await publish(work, { title: "Coupon", body: "", draft: false }, env, keep);
  writeFileSync(join(home, "bin/closed"), "");
  edit("다르게\n");
  await expect(extend(work, "x", env, keep)).rejects.toThrow("#12 is no longer open");
  expect((await propose(work, "Coupon", "", env)).about).toBe("team/shop · main ← mshr/coupon-2");
});

it("says how to get gh when it is not installed", async () => {
  rmSync(join(home, "bin/gh"));
  const path = execFileSync("sh", ["-c", "dirname $(command -v git)"], { encoding: "utf8" }).trim();
  mkdirSync(join(home, "only"));
  execFileSync("ln", ["-s", join(path, "git"), join(home, "only/git")]);
  await expect(propose(work, "Coupon", "", { ...env, PATH: join(home, "only") })).rejects.toThrow("GitHub CLI");
});
