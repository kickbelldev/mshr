import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "./testdir.js";

const CLI = join(import.meta.dirname, "..", "dist", "index.js");
let base: string;
let home: string;
let repo: string;

const run = (args: string[], extra: object = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: repo, encoding: "utf8",
  env: { ...process.env, HOME: home, MSHR_STATE_DIR: join(base, "state"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", MSHR_ROOT: "", MSHR_GRAPH: "", MSHR_PROJECT: "", MSHR_PROMPT_FILE: "", MSHR_DESKTOP: "", ...extra },
});
const json = (...args: string[]) => {
  const r = run([...args, "--json"]);
  expect(r.stderr).toBe("");
  return JSON.parse(r.stdout);
};
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const text = (name: string, body = "Do it well.") => `---\nname: ${name}\ndescription: How to ${name}\n---\n${body}\n`;
const mine = (app: string, name: string, body?: string) => put(join(home, app, "skills", name, "SKILL.md"), text(name, body));
const states = () => Object.fromEntries(json("skills").skills.map((s: { name: string; state: string }) => [s.name, s.state]));

beforeEach(() => {
  base = tempDir("mshr-skill-cli-");
  [home, repo] = [join(base, "home"), join(base, "home", "app")];
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(home, ".claude"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("msh skills", () => {
  it("gives a step a skill from wherever it is", () => {
    mine(".claude", "paint");
    expect(run(["skills"]).stdout).toContain("paint: How to paint\n  personal; not in the shared place yet");
    writeFileSync(join(repo, "mshr.yaml"), "version: 1\nnodes:\n  a: { agent: draw, skills: [paint] }\n");
    json("plan");
    json("run", "--foreground");
    const task = run(["next", "a"]).stdout;
    expect(task).toContain("- paint: How to paint (");
    expect(existsSync(/\(([^()]+SKILL\.md)\)/.exec(task)![1]!)).toBe(true);
    rmSync(join(home, ".claude/skills/paint"), { recursive: true });
    expect(run(["plan", "--replace"])).toMatchObject({ status: 1, stderr: expect.stringContaining("skill paint is not on this computer") });
    expect(run(["add", "b", "--agent", "x", "--skills", "paint"])).toMatchObject({ status: 1, stderr: expect.stringContaining("not on this computer") });
  });

  it("shows what gathering would do, then does exactly that", () => {
    mine(".claude", "paint");
    mine(".codex", "sing");
    mine(".claude", "cut", "one");
    mine(".codex", "cut", "two");
    const shown = json("skills", "gather");
    expect(shown).toMatchObject({ gathered: false, plans: [{ name: "cut", steps: [] }, { name: "paint" }, { name: "sing" }] });
    expect(run(["skills", "gather"]).stdout).toContain(`msh skills gather --accept ${shown.accept}`);
    expect(states()).toEqual({ cut: "differs", paint: "scattered", sing: "scattered" });

    mine(".claude", "paint", "Changed.");
    expect(run(["skills", "gather", "--accept", shown.accept])).toMatchObject({ status: 2, stderr: expect.stringContaining("Nothing was moved") });
    json("skills", "gather", "--accept", json("skills", "gather").accept);
    expect(states()).toEqual({ cut: "differs", paint: "shared", sing: "shared" });
    expect(realpathSync(join(home, ".claude/skills/sing"))).toBe(join(home, ".agents/skills/sing"));

    expect(run(["skills", "gather", "cut", "--accept", "x"])).toMatchObject({ status: 2, stderr: expect.stringContaining("nothing to gather") });
    const { skills } = json("skills", "gather", "cut", "--keep", "codex", "--accept", json("skills", "gather", "cut", "--keep", "codex").accept);
    expect(readFileSync(join(home, ".claude/skills/cut/SKILL.md"), "utf8")).toContain("two");
    expect(readFileSync(join(skills[0].backup, "cut/claude-code/SKILL.md"), "utf8")).toContain("one");
    expect(run(["skills", "gather"]).stdout).toContain("already shared");
    expect(run(["skills", "gather", "nope"])).toMatchObject({ status: 2, stderr: expect.stringContaining("no such skill: nope") });
  });

  it("lets an agent write a draft, and saves only what the user read", () => {
    expect(run(["skills", "draft", "paint"]).stdout).toContain(join(repo, ".mshr/skill-drafts/paint/SKILL.md"));
    const file = join(repo, ".mshr/skill-drafts/paint/SKILL.md");
    put(file, "---\nname: paint\n---\nUse blue.\n");
    expect(run(["skills", "draft", "paint"])).toMatchObject({ status: 1, stdout: expect.stringContaining("needs a description") });
    put(file, text("paint"));
    expect(run(["skills", "draft", "paint"], { MSHR_DESKTOP: "1" }).stdout).toContain("Skills page of the mshr app");
    expect(json("skills")).toMatchObject({ skills: [], drafts: [{ name: "paint" }] });

    const { accept } = json("skills", "save", "paint");
    expect(run(["skills", "save", "paint"]).stdout).toContain("  | Do it well.");
    put(file, text("paint", "Something else."));
    expect(run(["skills", "save", "paint", "--accept", accept])).toMatchObject({ status: 2, stderr: expect.stringContaining("Nothing was saved") });
    json("skills", "save", "paint", "--to", "repo", "--accept", json("skills", "save", "paint").accept);
    expect(json("skills")).toMatchObject({ skills: [{ name: "paint", scope: "repo", state: "shared" }], drafts: [] });
    expect(run(["skills", "save", "paint", "--to", "project"])).toMatchObject({ status: 2 });
  });

  it("does not let a running step or the app's lead change skills", () => {
    mine(".claude", "paint");
    const { accept } = json("skills", "gather");
    expect(run(["skills", "gather", "--accept", accept], { MSHR_PROMPT_FILE: "/x/prompt.md" })).toMatchObject({ status: 2, stderr: expect.stringContaining("only the user decides") });
    expect(run(["skills", "gather", "--accept", accept], { MSHR_DESKTOP: "1" })).toMatchObject({ status: 2, stderr: expect.stringContaining("only the user changes skills") });
    expect(states()).toEqual({ paint: "scattered" });
  });
});
