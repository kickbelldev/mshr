import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { tempDir } from "./testdir.js";

const CLI = join(import.meta.dirname, "..", "dist", "index.js");
let base: string;
let repo: string;
let dir: string;

const run = (args: string[], cwd = repo) => spawnSync(process.execPath, [CLI, ...args], {
  cwd, encoding: "utf8",
  env: { ...process.env, MSHR_STATE_DIR: join(base, "state"), MSHR_ROOT: "", MSHR_GRAPH: "", MSHR_PROMPT_FILE: "", MSHR_DESKTOP: "" },
});

beforeEach(() => {
  base = realpathSync(tempDir("mshr-context-cli-"));
  repo = join(base, "shop");
  mkdirSync(repo);
  mkdirSync(join(base, "state/projects/p1"), { recursive: true });
  writeFileSync(join(base, "state/projects/p1/project.json"), JSON.stringify({ name: "쇼핑몰", folders: [repo], at: 1 }));
  dir = join(base, "state/projects/p1/context");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("says where the project's folder is, follows its links and renames a note with them", () => {
  expect(run(["context"]).stdout).toContain(dir);
  writeFileSync(join(dir, "AGENTS.md"), "존댓말로 쓴다. [[쿠폰]]");
  writeFileSync(join(dir, "memory/쿠폰.md"), "하나만 쓴다. [[적립금]]");
  const shown = run(["context"]).stdout;
  expect(shown).toContain("존댓말로 쓴다.");
  expect(shown).toContain("- memory/쿠폰.md");
  expect(run(["context", "links", "쿠폰"]).stdout).toBe("memory/쿠폰.md\nlinks to:\n- 적립금 (not written yet)\nlinked from:\n- AGENTS.md: 존댓말로 쓴다. [[쿠폰]]\n");
  expect(run(["context", "rename", "쿠폰", "쿠폰 사용"]).stdout).toBe("renamed memory/쿠폰.md to memory/쿠폰 사용.md, and changed 1 link to it\n");
  expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("존댓말로 쓴다. [[쿠폰 사용]]");
  expect(run(["context", "rename", "쿠폰 사용", "a:b"])).toMatchObject({ status: 2, stderr: expect.stringContaining("cannot have") });
  // 프로젝트가 없는 것은 실패가 아니다: 리드가 다음 명령과 이어서 부른다.
  expect(run(["context"], base)).toMatchObject({ status: 0, stdout: expect.stringContaining("not in a project") });
  expect(run(["context", "links", "쿠폰"], base)).toMatchObject({ status: 2, stderr: expect.stringContaining("not in a project") });
});

it("tells a headless step about the folder, and does not run it again when a note changes", () => {
  writeFileSync(join(repo, "mshr.yaml"), `version: 1\nrunner: fake\nrunners:\n  fake: 'cat > prompt.txt; echo x >> ran.txt; echo "$MSHR_SHARED_DIR" > dir.txt; echo DONE'\nnodes:\n  a: { agent: draw }\n`);
  expect(run(["plan"]).status).toBe(0);
  expect(run(["run", "--foreground"]).status).toBe(0);
  expect(readFileSync(join(repo, "dir.txt"), "utf8").trim()).toBe(dir);
  expect(readFileSync(join(repo, "prompt.txt"), "utf8")).toContain(`shares this folder, besides the folders you work in: ${dir}`);
  writeFileSync(join(dir, "memory/x.md"), "new");
  writeFileSync(join(dir, "AGENTS.md"), "new rule");
  run(["plan", "--replace"]);
  run(["run", "--foreground"]);
  expect(readFileSync(join(repo, "ran.txt"), "utf8")).toBe("x\n");
});

it("points the lead and its workers at the folder", () => {
  writeFileSync(join(repo, "mshr.yaml"), "version: 1\nnodes:\n  a: { agent: draw }\n  b: { agent: paint }\n");
  run(["plan"]);
  run(["run", "--foreground"]);
  expect(run(["next", "a"]).stdout).toContain(`what this project shares: ${dir}`);
  const { claim } = JSON.parse(run(["next", "b", "--client", "claude-code", "--json"]).stdout).task;
  expect(run(["task", "b", "--claim", claim]).stdout).toContain("## What this project shares");
});
