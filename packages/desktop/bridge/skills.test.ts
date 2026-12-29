import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveProject } from "@mshr/core";
import { Skills, type Shelf } from "./skills.js";

let base: string, home: string, shop: string, web: string, skills: Skills;
const write = (dir: string, name: string, text = "본문") => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 다루기\n---\n${text}\n`);
};
const mine = (folder: string) => join(home, folder, "skills");
const drafts = (root: string) => join(root, ".mshr", "skill-drafts");
const look = () => skills.shelf([shop]);
const names = (shelf: Shelf) => shelf.groups.map((group) => [group.title, group.rows.map((row) => row.name)]);

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "mshr-shelf-")));
  home = join(base, "home");
  [shop, web] = [join(home, "dev", "shop"), join(home, "dev", "web")];
  for (const dir of [shop, web]) mkdirSync(join(dir, ".git"), { recursive: true });
  mkdirSync(mine(".claude"), { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("MSHR_STATE_DIR", join(base, "state"));
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) vi.stubEnv(name, "");
  skills = new Skills();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

/** 임시 폴더의 이름과 시각을 지워 파일로 남길 수 있게 한다. */
const steady = (value: unknown) => JSON.stringify(value, null, 1).replaceAll(base, "/tmp").replace(/changed [^"]*/g, "changed Dec 29, 2026, 9:00 AM") + "\n";

describe("the Skills page", () => {
  // src/scene.rs의 테스트가 같은 파일을 읽는다. 화면의 모양을 바꾸면 -u로 고쳐 쓴다.
  it("sorts skills by where they belong, and sets apart what is not shared", async () => {
    const project = saveProject({ name: "가게", folders: [shop, web] })!;
    write(join(project.dir, ".agents/skills"), "brand");
    write(join(web, ".agents/skills"), "weave");
    write(mine(".agents"), "pdf");
    write(mine(".claude"), "cut", "하나");
    write(mine(".codex"), "cut", "둘");
    write(drafts(shop), "deploy");
    look();
    skills.look([{ key: `${mine(".agents")}\0pdf`, keep: null }]);
    skills.gather();
    skills.pick(project.id, "pdf", true);
    const shelf = look();
    expect(names(shelf)).toEqual([["가게", ["brand", "pdf"]], ["Personal", ["pdf"]]]);
    expect(shelf.loose.map((row) => [row.name, row.note, row.choose])).toEqual([["weave", "web. Claude Code does not see it", false], ["cut", "Personal. Claude Code and Codex have different versions", true]]);
    expect(shelf.homes.map((one) => one.label)).toEqual(["가게", "Personal", "shop", "web"]);
    // 프로젝트에 넣은 스킬은 그 프로젝트의 어느 폴더에서 요청하든 골라져 있다.
    expect(shelf.groups[1]!.rows[0]).toMatchObject({ projects: [project.id], chosen: [shop, web], only: null });
    const gathering = skills.look([{ key: shelf.loose[1]!.key, keep: "codex" }]);
    const reading = skills.open(shelf.drafts[0]!.key);
    await expect(steady({ shelf, gathering, reading }).replaceAll(project.id, "p1")).toMatchFileSnapshot("skills.fixture.json");
  });

  it("gathers exactly what was shown", () => {
    write(mine(".claude"), "pdf");
    write(mine(".codex"), "cut", "하나");
    write(mine(".claude"), "cut", "둘");
    const keys = look().loose.map((row) => ({ key: row.key, keep: null }));
    expect(skills.look(keys)).toMatchObject({ ready: 1, items: [{ name: "cut", steps: [], versions: [{ keep: false }, { keep: false }] }, { name: "pdf", steps: ["Move ~/.claude/skills/pdf to ~/.agents/skills/pdf", "Link ~/.claude/skills/pdf to it, for Claude Code"] }] });
    expect(skills.gather()).toBe("Gathered 1 skill.");
    expect(() => skills.gather()).toThrow(/Look at it again/);
    skills.look([{ key: keys[0]!.key, keep: "codex" }]);
    expect(skills.gather()).toMatch(/What was replaced is in/);
    expect(readFileSync(join(mine(".claude"), "cut", "SKILL.md"), "utf8")).toContain("하나");
    expect(look().loose).toEqual([]);
  });

  it("saves a draft only after it was read, as it was read", () => {
    write(drafts(shop), "deploy");
    const [draft] = look().drafts;
    const to = look().homes[0]!.key;
    expect(() => skills.save(draft!.key, to)).toThrow("Read it first.");
    expect(skills.open(draft!.key)).toMatchObject({ facts: "1 file. No scripts", home: to });
    write(drafts(shop), "deploy", "바뀐 글");
    expect(() => skills.save(draft!.key, to)).toThrow(/changed since/);
    skills.open(draft!.key);
    skills.save(draft!.key, to);
    expect(look()).toMatchObject({ drafts: [], groups: [{ title: "Personal", rows: [{ name: "deploy" }] }] });
    write(drafts(shop), "other");
    skills.discard(look().drafts[0]!.key);
    expect(look().drafts).toEqual([]);
  });

  it("writes a new skill where the user said", () => {
    const shopHome = look().homes.find((one) => one.label === "shop")!.key;
    skills.write(shopHome, { name: "deploy", about: "배포할 때", text: "이렇게 한다" });
    expect(existsSync(join(shop, ".claude/skills/deploy/SKILL.md"))).toBe(true);
    expect(look().groups[0]).toMatchObject({ title: "shop", rows: [{ name: "deploy", about: "배포할 때", only: [shop] }] });
    expect(() => skills.write(shopHome, { name: "deploy", about: "a", text: "b" })).toThrow(/already is a skill/);
    expect(() => skills.write("/nowhere", { name: "x", about: "a", text: "b" })).toThrow(/no longer there/);
  });
});
