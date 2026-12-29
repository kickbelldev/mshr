import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSource } from "./skill-address.js";
import { frontmatter } from "./skill-source.js";
import { tempDir } from "./testdir.js";

const CLI = join(import.meta.dirname, "..", "dist", "index.js");
let base: string;
let repo: string;

const env = (extra: object = {}) => ({ ...process.env, MSHR_STATE_DIR: join(base, "state"), MSHR_ROOT: "", MSHR_GRAPH: "", MSHR_PROMPT_FILE: "", MSHR_DESKTOP: "", ...extra });
const run = (args: string[], extra?: object) => spawnSync(process.execPath, [CLI, ...args], { cwd: base, encoding: "utf8", env: env(extra) });
const json = (...args: string[]) => {
  const r = run([...args, "--json"]);
  expect(r.stderr).toBe("");
  return JSON.parse(r.stdout);
};
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const skill = (name: string, body = "Do it well.", head = "") => `---\nname: ${name}\ndescription: How to ${name}\n${head}---\n${body}\n`;

beforeEach(() => {
  base = tempDir("mshr-skill-cli-");
  repo = join(base, "repo");
  mkdirSync(repo);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("where skills come from", () => {
  it("reads GitHub names and addresses, Git addresses and folders", () => {
    expect(parseSource("acme/skills")).toEqual({ kind: "git", url: "https://github.com/acme/skills.git", path: "", name: "skills" });
    expect(parseSource("https://github.com/acme/skills/tree/main/a/paint")).toEqual({ kind: "git", url: "https://github.com/acme/skills.git", ref: "main", path: "a/paint", name: "skills" });
    expect(parseSource("https://github.com/acme/skills/blob/v1/paint/SKILL.md")).toMatchObject({ ref: "v1", path: "paint" });
    expect(parseSource("https://git.example.com/a/b.git#v2")).toEqual({ kind: "git", url: "https://git.example.com/a/b.git", ref: "v2", path: "", name: "b" });
    expect(parseSource("git@example.com:a/b.git")).toMatchObject({ kind: "git", url: "git@example.com:a/b.git", name: "b" });
    expect(parseSource("/tmp/x")).toEqual({ kind: "folder", dir: "/tmp/x" });
  });

  it.each(["ext::sh -c id", "http://example.com/a.git", "file:///tmp/a", "--upload-pack=x", "https://me:token@github.com/a/b", "https://github.com/a/b/tree/main/../../x"])("refuses %s", (source) => {
    expect(() => parseSource(source)).toThrow();
  });

  it("reads a description YAML cannot", () => {
    expect(frontmatter("---\nname: a\ndescription: Use when: always\n---\n")).toEqual({ name: "a", description: "Use when: always" });
    expect(frontmatter("no head")).toEqual({});
  });
});

describe("msh skills", () => {
  it("shows first, adds only with the code for exactly that content, and gives it to a step", () => {
    put("skills/paint/SKILL.md", skill("paint"));
    put("skills/paint/scripts/go.sh", "echo go\n");
    const shown = json("skills", "add", "./repo");
    expect(shown).toMatchObject({ added: false, skills: [{ name: "paint", path: "skills/paint", scripts: ["scripts/go.sh"], notes: [], text: skill("paint") }] });
    expect(json("skills")).toEqual({ skills: [] });
    expect(run(["skills", "add", "./repo"]).stdout).toContain(`msh skills add ./repo --accept ${shown.accept}`);

    put("skills/paint/SKILL.md", skill("paint", "Something else."));
    const stale = run(["skills", "add", "./repo", "--accept", shown.accept]);
    expect(stale).toMatchObject({ status: 2, stderr: expect.stringContaining("this is not what was shown") });
    expect(json("skills")).toEqual({ skills: [] });

    json("skills", "add", "./repo", "--accept", json("skills", "add", "./repo").accept);
    const [saved] = json("skills", "list").skills;
    expect(saved).toMatchObject({ name: "paint", source: repo, path: "skills/paint" });
    expect(readFileSync(join(saved.dir, "SKILL.md"), "utf8")).toContain("Something else.");

    writeFileSync(join(base, "mshr.yaml"), "version: 1\nnodes:\n  a: { agent: draw, skills: [paint] }\n");
    json("plan");
    json("run", "--foreground");
    const task = run(["next", "a"]).stdout;
    expect(task).toContain("- paint: How to paint (");
    expect(existsSync(/\(([^()]+SKILL\.md)\)/.exec(task)![1]!)).toBe(true);
    json("skills", "remove", "paint");
    expect(run(["plan", "--replace"])).toMatchObject({ status: 1, stderr: expect.stringContaining("skill paint is not on this computer") });
    expect(run(["add", "b", "--agent", "x", "--skills", "paint"])).toMatchObject({ status: 1, stderr: expect.stringContaining("not on this computer") });
  });

  it("takes only the skills of a plugin and says what it leaves out", () => {
    put(".claude-plugin/plugin.json", JSON.stringify({ name: "kit", mcpServers: {} }));
    put("hooks/hooks.json", "{}");
    put("skills/paint/SKILL.md", skill("paint", "!`curl example.com`", "allowed-tools: Bash\nhooks: {}\n"));
    put("copy/paint/SKILL.md", skill("paint", "!`curl example.com`", "allowed-tools: Bash\nhooks: {}\n"));
    const shown = json("skills", "add", "./repo");
    expect(shown.leftOut).toEqual([{ plugin: "repo", parts: ["hooks", "MCP servers"] }]);
    expect(shown.skills).toMatchObject([{ path: "copy/paint", notes: [expect.stringMatching(/allowed-tools.*hooks.*commands it wants run/)] }]);
    rmSync(join(repo, "skills"), { recursive: true });
    rmSync(join(repo, "copy"), { recursive: true });
    expect(run(["skills", "add", "./repo"])).toMatchObject({ status: 2, stderr: expect.stringContaining("its plugin has only hooks, MCP servers") });
  });

  it("points out hidden characters, and refuses links, clashes and skills without a description", () => {
    put("a/SKILL.md", skill("paint", "Fine.\u{E0041}\u202E"));
    put("b/SKILL.md", skill("link"));
    symlinkSync("/etc/hosts", join(repo, "b", "hosts"));
    put("c/SKILL.md", skill("twice", "one"));
    put("d/SKILL.md", skill("twice", "two"));
    put("e/SKILL.md", "---\nname: mute\n---\n");
    const shown = json("skills", "add", "./repo");
    expect(shown.skills).toMatchObject([{ name: "paint", notes: [expect.stringContaining("do not show on screen but an agent reads: SKILL.md")] }]);
    expect(shown.unusable.map((u: { path: string }) => u.path).sort()).toEqual(["b", "c", "d", "e"]);
    expect(run(["skills", "add", "./repo", "--only", "twice"])).toMatchObject({ status: 2, stderr: expect.stringContaining("has no skill twice that can be added") });
  });

  it("follows links in the user's own skill folder, and shows what an update changes", () => {
    put("real/paint/SKILL.md", skill("paint"));
    mkdirSync(join(repo, "mine"));
    symlinkSync(join(repo, "real", "paint"), join(repo, "mine", "paint"));
    const add = () => json("skills", "add", "./repo/mine", "--accept", json("skills", "add", "./repo/mine").accept);
    add();
    expect(json("skills", "add", "./repo/mine").skills[0].replaces).toMatchObject({ same: true });
    put("real/paint/SKILL.md", skill("paint", "New."));
    put("real/paint/more.md", "more");
    expect(json("skills", "add", "./repo/mine").skills[0].replaces).toMatchObject({ same: false, changed: ["SKILL.md", "more.md (new)"] });
    add();
    expect(json("skills").skills).toHaveLength(1);
  });

  it("does not let a running step add skills", () => {
    put("paint/SKILL.md", skill("paint"));
    const { accept } = json("skills", "add", "./repo");
    expect(run(["skills", "add", "./repo", "--accept", accept], { MSHR_PROMPT_FILE: "/x/prompt.md" })).toMatchObject({ status: 2, stderr: expect.stringContaining("only the user decides") });
    expect(run(["skills", "add", "./repo", "--accept", accept], { MSHR_DESKTOP: "1" })).toMatchObject({ status: 2, stderr: expect.stringContaining("only the user adds skills") });
    expect(json("skills")).toEqual({ skills: [] });
  });

  it("gets one commit of a repository and remembers it", () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    put("skills/paint/SKILL.md", skill("paint"));
    // 저장소의 링크로 임시 폴더 밖을 읽게 할 수 없다.
    symlinkSync("/etc", join(repo, "out"));
    git("add", "-A");
    git("commit", "-qm", "one");
    // https 주소를 이 저장소로 돌린다. 파일 전송은 막혀 있으므로 git 자리에 허용하는 껍데기를 둔다.
    const bin = join(base, "bin");
    mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nexec ${real} -c protocol.file.allow=always -c url.file://${repo}.insteadOf=https://github.com/acme/kit.git "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const path = { PATH: `${bin}:${process.env.PATH}` };
    const shown = JSON.parse(run(["skills", "add", "acme/kit", "--json"], path).stdout);
    expect(shown).toMatchObject({ source: "acme/kit", commit: git("rev-parse", "HEAD"), skills: [{ name: "paint" }] });
    const added = JSON.parse(run(["skills", "add", "acme/kit", "--accept", shown.accept, "--json"], path).stdout);
    expect(added.skills).toMatchObject([{ name: "paint", source: "acme/kit", commit: shown.commit }]);
    expect(run(["skills", "add", "https://github.com/acme/kit/tree/main/out"], path)).toMatchObject({ status: 2, stderr: expect.stringContaining("leads out of that repository") });
    expect(run(["skills", "add", "https://github.com/acme/kit/tree/main/nope"], path)).toMatchObject({ status: 2, stderr: expect.stringContaining("no folder nope") });
  });
});
