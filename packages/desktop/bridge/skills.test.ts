import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FoundSkill } from "../../cli/src/skill-source.js";
import { foundOf, Skills } from "./skills.js";

const skill = (name: string, extra: Partial<FoundSkill> = {}): FoundSkill => ({
  name, description: `${name} 다루기`, path: `skills/${name}`, digest: name, files: ["SKILL.md"], bytes: 900, scripts: [], text: `---\nname: ${name}\n---\n<!-- 숨은 말 -->\n본문`, notes: [], ...extra,
});
const contents = {
  source: "acme/kit", commit: "719bc4d770aa", unusable: [{ path: "old", reason: "it has no description" }], leftOut: [{ plugin: "kit", parts: ["hooks", "MCP servers"] }],
  skills: [
    skill("pdf", { files: ["SKILL.md", "fill.py"], bytes: 14_000, scripts: ["fill.py"], notes: ["mshr leaves out its hooks"], replaces: { source: "acme/old", commit: "abcdef012345", same: false, changed: ["SKILL.md", "fill.py (new)"] } }),
    skill("brand", { replaces: { source: "acme/kit", same: true, changed: [] } }),
  ],
};

describe("foundOf", () => {
  // src/scene.rs의 테스트가 같은 파일을 읽는다. 화면의 모양을 바꾸면 -u로 고쳐 쓴다.
  it("says what is inside, what changes and what is left out", async () => {
    await expect(JSON.stringify(foundOf(contents), null, 1) + "\n").toMatchFileSnapshot("skills.fixture.json");
  });

  it("links only to GitHub, at the commit that was looked at", () => {
    const links = (source: string, commit?: string) => foundOf({ ...contents, source, commit }).items.map((i) => i.link)[0];
    expect(links("https://github.com/acme/kit/tree/main/plugins/a b", "c0")).toBe("https://github.com/acme/kit/tree/c0/plugins/a%20b/skills/pdf");
    expect(links("https://gitlab.com/acme/kit", "c0")).toBeNull();
    expect(links("/home/me/skills")).toBeNull();
  });
});

describe("Skills", () => {
  const MSH = join(import.meta.dirname, "../../cli/dist/index.js");
  let home: string, source: string, skills: Skills;
  const write = (name: string, text: string) => {
    mkdirSync(join(source, name), { recursive: true });
    writeFileSync(join(source, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 다루기\n---\n${text}\n`);
  };
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-desktop-skills-")));
    source = join(home, "kit");
    write("pdf", "하나");
    write("brand", "둘");
    vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
    skills = new Skills(MSH, Promise.resolve({ ...process.env }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("adds only what was chosen, and only as it was shown", async () => {
    expect((await skills.look(source))!.items.map((i) => i.name)).toEqual(["brand", "pdf"]);
    expect(skills.kept()).toEqual([]);
    await skills.add(["pdf"]);
    expect(skills.kept()).toMatchObject([{ name: "pdf", about: "pdf 다루기" }]);

    await skills.look(source);
    write("brand", "그사이 바뀐 말");
    await expect(skills.add(["brand"])).rejects.toThrow("changed since");
    expect(skills.kept()).toHaveLength(1);
    skills.remove("pdf");
    expect(skills.kept()).toEqual([]);
  });

  it("drops a look the user gave up on, and says why one failed", async () => {
    const first = skills.look(source);
    await expect(skills.look(join(home, "nowhere"))).rejects.toThrow(/^no such folder/);
    expect(await first).toBeUndefined();
    await expect(skills.add(["pdf"])).rejects.toThrow("again");
    const dropped = skills.look(source);
    await skills.look(null);
    expect(await dropped).toBeUndefined();
  });
});
