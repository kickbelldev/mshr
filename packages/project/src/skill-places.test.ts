import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digestOf } from "@mshr/core";
import { saveProject } from "./projects.js";
import { amendSkill, checkDraft, discardDraft, editable, gather, gatherPlan, listDrafts, removeSkill, saveDraft, writeSkill } from "./skill-moves.js";
import { findSkill, listSkills, personalHome, pickSkill, projectHome, repoHome } from "./skill-places.js";

let base: string;
let home: string;
let repo: string;

const text = (name: string, body = "Do it well.") => `---\nname: ${name}\ndescription: How to ${name}\n---\n${body}\n`;
const put = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** 스킬을 이 폴더 아래에 만든다. */
const skill = (dir: string, name: string, body?: string) => put(join(dir, name, "SKILL.md"), text(name, body));
const seen = () => listSkills(repo).map((s) => [s.name, s.scope, s.state, ...(s.hidden ? ["hidden"] : [])].join(" "));
const read = (dir: string) => readFileSync(join(dir, "SKILL.md"), "utf8");
const shared = () => join(home, ".agents", "skills");
const claude = () => join(home, ".claude", "skills");
const codex = () => join(home, ".codex", "skills");

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "mshr-places-")));
  home = join(base, "home");
  repo = join(home, "dev", "app");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(claude(), { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("MSHR_STATE_DIR", join(base, "state"));
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

describe("where skills are", () => {
  it("puts the project the work was given to before others with the same folder", () => {
    const [one, two] = [saveProject({ name: "one", folders: [repo] })!, saveProject({ name: "two", folders: [repo] })!];
    for (const project of [one, two]) skill(projectHome(project).dir, "paint", project.name);
    const away = saveProject({ name: "away", folders: [] })!;
    skill(projectHome(away).dir, "sing");
    expect([one, two].map((project) => read(findSkill(repo, "paint", project.id)!).includes(`\n${project.name}\n`))).toEqual([true, true]);
    // 폴더가 아니라 작업에 적힌 프로젝트로만 이어진 스킬도 찾는다.
    expect([findSkill(repo, "sing"), findSkill(repo, "sing", away.id)]).toEqual([undefined, join(projectHome(away).dir, "sing")]);
    expect(listSkills(repo, away.id).find((s) => s.name === "sing")).toMatchObject({ scope: "project", picked: true });
  });

  it("finds the shared place of the repository, the project and the user, nearest first", () => {
    const web = join(home, "dev", "web");
    mkdirSync(join(web, ".git"), { recursive: true });
    const project = saveProject({ name: "shop", folders: [repo, web] })!;
    for (const [dir, body] of [[repoHome(repo).dir, "repo"], [projectHome(project).dir, "project"], [shared(), "mine"]] as const) skill(dir, "paint", body);
    skill(repoHome(web).dir, "weave");
    skill(shared(), "sing");
    mkdirSync(join(repo, "packages", "a"), { recursive: true });
    expect(read(findSkill(join(repo, "packages", "a"), "paint")!)).toContain("repo");
    // 같은 프로젝트의 다른 저장소에서는 프로젝트의 것이 먼저다.
    expect(read(findSkill(web, "paint")!)).toContain("project");
    expect(findSkill(repo, "weave")).toBe(join(web, ".agents/skills/weave"));
    expect(read(findSkill(base, "paint")!)).toContain("mine");
    expect(findSkill(base, "weave")).toBeUndefined();
    expect(seen()).toEqual(["paint repo unlinked", "paint project shared hidden", "weave repo unlinked", "paint personal unlinked hidden", "sing personal unlinked"]);
    // 원본은 개인 것인데 프로젝트에 넣어 둔 스킬.
    pickSkill(project, "sing", true);
    expect(listSkills(web).filter((s) => s.picked).map((s) => s.name)).toEqual(["paint", "sing"]);
    pickSkill(project, "sing", false);
    expect(listSkills(web).find((s) => s.name === "sing")!.picked).toBeUndefined();
  });

  it("tells apart what is shared, scattered, different and linked elsewhere", () => {
    skill(shared(), "a-shared");
    symlinkSync("../../.agents/skills/a-shared", join(claude(), "a-shared"));
    skill(claude(), "b-only-claude");
    skill(claude(), "c-twice");
    skill(codex(), "c-twice");
    skill(claude(), "d-differs", "one");
    skill(codex(), "d-differs", "two");
    skill(join(base, "elsewhere"), "e-link");
    symlinkSync(join(base, "elsewhere", "e-link"), join(claude(), "e-link"));
    skill(join(codex(), ".system"), "imagegen");
    expect(seen()).toEqual(["a-shared personal shared", "b-only-claude personal scattered", "c-twice personal scattered", "d-differs personal differs", "e-link personal linked"]);
    // Claude Code를 쓰지 않는 컴퓨터에는 이을 곳이 없다.
    rmSync(join(home, ".claude"), { recursive: true });
    expect(seen()[0]).toBe("a-shared personal shared");
  });

  it("treats a whole folder linked to the shared place as shared", () => {
    skill(shared(), "paint");
    rmSync(claude(), { recursive: true });
    symlinkSync("../.agents/skills", claude());
    expect(seen()).toEqual(["paint personal shared"]);
  });

  it("reads the skills of plugins that are on, and those of the account", () => {
    const kit = join(home, ".claude/plugins/cache/m/kit/1.0.0");
    skill(join(kit, "skills"), "paint");
    skill(join(kit, "more"), "sing");
    put(join(kit, ".claude-plugin/plugin.json"), JSON.stringify({ name: "kit", skills: ["./more/", "../../../../.."] }));
    skill(join(home, ".claude/plugins/off/skills"), "no");
    put(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: { "kit@m": [{ installPath: kit }], "off@m": [{ installPath: join(home, ".claude/plugins/off") }] } }));
    put(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "kit@m": true, "off@m": false } }));
    for (const version of ["1.9.0", "1.10.0"]) skill(join(home, ".codex/plugins/cache/m/tool", version, "skills"), "cut", version);
    put(join(home, ".codex/config.toml"), '[plugins."tool@m"]\nenabled = true\n\n[plugins."gone@m"]\nenabled = false\n');
    skill(join(claude(), "synced", "acct"), "slides");
    expect(seen()).toEqual(["kit:paint personal managed", "kit:sing personal managed", "tool:cut personal managed", "anthropic-skills:slides personal managed"]);
    expect(read(findSkill(repo, "tool:cut")!)).toContain("1.10.0");
    expect(findSkill(repo, "off:no")).toBeUndefined();
  });
});

describe("gathering scattered skills", () => {
  it("moves one to the shared place and leaves Claude Code a link", () => {
    skill(claude(), "paint");
    const plan = gatherPlan(personalHome(), "paint")!;
    expect(plan.steps).toEqual([`move ${claude()}/paint to ${shared()}/paint`, `link ${claude()}/paint to it, for Claude Code`]);
    expect(existsSync(shared())).toBe(false);
    expect(gather(personalHome(), "paint", plan.code)).toEqual({});
    expect(readlinkSync(join(claude(), "paint"))).toBe("../../.agents/skills/paint");
    expect(read(join(claude(), "paint"))).toBe(text("paint"));
    expect(seen()).toEqual(["paint personal shared"]);
    expect(gatherPlan(personalHome(), "paint")).toBeUndefined();
  });

  it("keeps the extra copies in the backup folder", () => {
    skill(claude(), "paint");
    skill(codex(), "paint");
    const { backup } = gather(personalHome(), "paint", gatherPlan(personalHome(), "paint")!.code);
    expect(read(join(backup!, "paint", "codex"))).toBe(text("paint"));
    expect(existsSync(join(codex(), "paint"))).toBe(false);
    expect(seen()).toEqual(["paint personal shared"]);
  });

  it("asks which one to keep when they differ", () => {
    skill(shared(), "paint", "old");
    skill(claude(), "paint", "new");
    const plan = gatherPlan(personalHome(), "paint")!;
    expect(plan).toMatchObject({ steps: [], versions: [{ places: ["shared"] }, { places: ["claude-code"] }] });
    expect(() => gather(personalHome(), "paint", plan.code)).toThrow(/choose which one to keep/);
    const { backup } = gather(personalHome(), "paint", gatherPlan(personalHome(), "paint", "claude-code")!.code, "claude-code");
    expect(read(join(shared(), "paint"))).toContain("new");
    expect(read(join(backup!, "paint", "shared"))).toContain("old");
    expect(lstatSync(join(claude(), "paint")).isSymbolicLink()).toBe(true);
  });

  it("moves nothing when it changed since it was shown, or holds links", () => {
    skill(claude(), "paint");
    const { code } = gatherPlan(personalHome(), "paint")!;
    skill(claude(), "paint", "Changed.");
    expect(() => gather(personalHome(), "paint", code)).toThrow(/changed since/);
    symlinkSync("/etc/hosts", join(claude(), "paint", "hosts"));
    expect(() => gatherPlan(personalHome(), "paint")).toThrow(/Move it to/);
    expect(seen()).toEqual(["paint personal scattered"]);
  });

  it("puts everything back when a step fails", () => {
    skill(claude(), "paint");
    skill(codex(), "paint");
    const { code } = gatherPlan(personalHome(), "paint")!;
    // 공통 자리를 만들 수 없다.
    writeFileSync(join(home, ".agents"), "");
    expect(() => gather(personalHome(), "paint", code)).toThrow();
    expect([read(join(claude(), "paint")), read(join(codex(), "paint"))]).toEqual([text("paint"), text("paint")]);
  });

  it("links a shared skill Claude Code does not see, and leaves links to other places alone", () => {
    skill(shared(), "paint");
    const plan = gatherPlan(personalHome(), "paint")!;
    expect(plan.steps).toEqual([`link ${claude()}/paint to it, for Claude Code`]);
    gather(personalHome(), "paint", plan.code);
    expect(seen()).toEqual(["paint personal shared"]);
    skill(join(base, "elsewhere"), "sing");
    symlinkSync(join(base, "elsewhere", "sing"), join(claude(), "sing"));
    expect(gatherPlan(personalHome(), "sing")).toBeUndefined();
  });

  it("works when the user's folders are themselves links", () => {
    rmSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(base, "dotfiles", "claude"), { recursive: true });
    symlinkSync(join(base, "dotfiles", "claude"), join(home, ".claude"));
    skill(claude(), "paint");
    expect(seen()).toEqual(["paint personal scattered"]);
    gather(personalHome(), "paint", gatherPlan(personalHome(), "paint")!.code);
    expect(read(join(claude(), "paint"))).toBe(text("paint"));
  });
});

describe("new skills", () => {
  const draft = (name: string, content = text(name)) => put(join(repo, ".mshr/skill-drafts", name, "SKILL.md"), content);

  it("saves what the user wrote, where every agent sees it", () => {
    writeSkill(personalHome(), { name: "paint", description: 'Use when: "blue"\nis needed', body: "Use blue." });
    expect(listSkills(repo)).toMatchObject([{ name: "paint", description: 'Use when: "blue" is needed', state: "shared" }]);
    expect(read(join(claude(), "paint"))).toContain("Use blue.");
    expect(() => writeSkill(personalHome(), { name: "paint", description: "x", body: "y" })).toThrow(/already is a skill/);
    expect(() => writeSkill(personalHome(), { name: "../x", description: "x", body: "y" })).toThrow(/lower-case/);
  });

  it("changes only what the user edits, and only what they read", () => {
    const digest = () => digestOf(join(shared(), "pdf"))!;
    put(join(shared(), "pdf", "SKILL.md"), "---\nname: pdf\n# 도구\nallowed-tools: Read, Bash(pdftotext *)\ndescription: >-\n  PDF: 읽고\n  쓰기\n\n  나누기\nversion: 2\n---\n옛 안내\n");
    const was = digest();
    amendSkill(personalHome(), "pdf", was, { description: "PDF: 읽고 쓰기 나누기", body: "새 안내" });
    expect(read(join(shared(), "pdf"))).toBe("---\nname: pdf\n# 도구\nallowed-tools: Read, Bash(pdftotext *)\ndescription: >-\n  PDF: 읽고\n  쓰기\n\n  나누기\nversion: 2\n---\n\n새 안내\n");
    expect(() => amendSkill(personalHome(), "pdf", was, { description: "a", body: "b" })).toThrow(/changed since it was shown/);
    amendSkill(personalHome(), "pdf", digest(), { description: 'PDF에서 "표"를 꺼낼 때', body: "새 안내" });
    expect(read(join(shared(), "pdf"))).toBe('---\nname: pdf\n# 도구\nallowed-tools: Read, Bash(pdftotext *)\ndescription: "PDF에서 \\"표\\"를 꺼낼 때"\nversion: 2\n---\n\n새 안내\n');
    expect(() => amendSkill(personalHome(), "pdf", digest(), { description: " ", body: "b" })).toThrow("Say when to use it.");
  });

  it("removes a skill with its links, and keeps it in the backup folder", () => {
    mkdirSync(claude(), { recursive: true });
    writeSkill(personalHome(), { name: "pdf", description: "PDF", body: "안내" });
    const digest = digestOf(join(shared(), "pdf"))!;
    const kept = removeSkill(personalHome(), "pdf", digest);
    expect([readdirSync(shared()), readdirSync(claude())]).toEqual([[], []]);
    expect(read(join(kept, "pdf", "shared"))).toContain("안내");
    // 폴더 전체가 이어져 있어도 원본 하나만 옮긴다.
    rmSync(claude(), { recursive: true });
    symlinkSync(shared(), claude(), "dir");
    skill(shared(), "cut");
    removeSkill(personalHome(), "cut", digestOf(join(shared(), "cut"))!);
    expect([readdirSync(shared()), lstatSync(claude()).isSymbolicLink()]).toEqual([[], true]);
  });

  it("does not touch a skill with several copies, or a link to somewhere else", () => {
    skill(claude(), "cut", "하나");
    skill(codex(), "cut", "둘");
    skill(join(base, "elsewhere"), "far");
    mkdirSync(shared(), { recursive: true });
    symlinkSync(join(base, "elsewhere", "far"), join(shared(), "far"), "dir");
    skill(claude(), "one");
    expect(["cut", "far", "one"].map((name) => editable(personalHome(), name)?.place)).toEqual([undefined, undefined, "claude-code"]);
  });

  it("keeps an agent's draft from every agent until the user saves exactly what they read", () => {
    draft("paint");
    expect(seen()).toEqual([]);
    const [shown] = listDrafts(repo);
    expect(shown).toMatchObject({ name: "paint", description: "How to paint", problems: [], files: ["SKILL.md"] });
    draft("paint", text("paint", "Something else."));
    expect(() => saveDraft(repo, "paint", shown!.digest!, repoHome(repo))).toThrow(/changed since/);
    saveDraft(repo, "paint", checkDraft(repo, "paint").digest!, repoHome(repo));
    expect(seen()).toEqual(["paint repo shared"]);
    expect(listDrafts(repo)).toEqual([]);
  });

  it("says what a draft still needs, and keeps a discarded one in the backup folder", () => {
    draft("paint", "---\nname: other\n---\n");
    expect(checkDraft(repo, "paint").problems).toHaveLength(3);
    expect(checkDraft(repo, "nothing").problems).toEqual(["there is no SKILL.md yet"]);
    expect(() => checkDraft(repo, "../paint")).toThrow(/not a skill name/);
    discardDraft(repo, "paint");
    expect(listDrafts(repo)).toEqual([]);
    const [when] = readdirSync(join(base, "state", "skill-backups"));
    expect(existsSync(join(base, "state", "skill-backups", when!, "paint", "draft", "SKILL.md"))).toBe(true);
  });
});
