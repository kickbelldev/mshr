import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimNext, viewTask } from "./agent.js";
import { claimForClient } from "./client.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { validateGraph } from "./graph.js";
import { applyEdits } from "./graph-edits.js";
import { resolveNodeRunner } from "./runners.js";
import { skillDigest, skillFiles } from "./skill-files.js";
import { missingSkills } from "./skills.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { setUpperLayer } from "./upper.js";

let base: string;
let store: Store;

const home = (name: string) => join(base, "home", ".agents", "skills", name);
/** 개인 스킬을 만들거나 고친다. */
function bring(name: string, body = "Use blue.") {
  const dir = home(name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: How to ${name}\n---\n${body}\n`);
  writeFileSync(join(dir, "scripts", "go.sh"), "echo go\n");
  chmodSync(join(dir, "scripts", "go.sh"), 0o755);
}
const removeSkill = (name: string) => rmSync(home(name), { recursive: true });
const plan = (nodes: GraphSpec["nodes"], extra: Partial<GraphSpec> = {}) => store.append({ type: "plan", graph: { version: 1, runners: { echo: 'cat "$MSHR_PROMPT_FILE"; echo DONE' }, nodes, ...extra } });
const status = (id: string) => deriveState(store.events()).nodes.get(id);
const prompt = (id: string) => readFileSync(join(store.runDir(id), "prompt.md"), "utf8");
const handed = (text: string) => /\(([^()]+SKILL\.md)\)/.exec(text)![1]!;
const again = async () => {
  store.append({ type: "reset" });
  await runWorker(store, { pollMs: 5 });
};

// 스킬이 어디에 있는지는 위층이 답한다 (@mshr/project). 여기서는 개인 자리 하나만 둔다.
setUpperLayer({ placeOf: () => undefined, graphsAt: () => [], skillDir: (_, name) => (existsSync(home(name)) ? home(name) : undefined) });

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "mshr-skills-"));
  vi.stubEnv("MSHR_STATE_DIR", join(base, "state"));
  vi.stubEnv("HOME", join(base, "home"));
  mkdirSync(join(base, "project"));
  store = Store.init(join(base, "project"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

describe("a skill folder", () => {
  it("sees a changed file and a changed permission, and refuses links", () => {
    bring("paint");
    const dir = home("paint");
    expect(skillFiles(dir)).toEqual(["SKILL.md", "scripts/go.sh"]);
    const before = skillDigest(dir);
    chmodSync(join(dir, "scripts", "go.sh"), 0o644);
    expect(skillDigest(dir)).not.toBe(before);
    symlinkSync("/etc/hosts", join(dir, "hosts"));
    expect(() => skillDigest(dir)).toThrow(/hosts is a link/);
  });
});

describe("skills on a node", () => {
  it("accepts names on agent nodes only", () => {
    const errors = (node: object) => validateGraph({ version: 1, nodes: { a: node } } as GraphSpec).map((e) => e.message).join();
    expect(errors({ agent: "x", skills: ["paint"] })).toBe("");
    expect(errors({ run: "x", skills: ["paint"] })).toMatch(/only applies to agent nodes/);
    expect(errors({ agent: "x", skills: "paint" })).toMatch(/must be a list/);
    expect(errors({ agent: "x", skills: ["kit:Paint"] })).toBe("");
    expect(errors({ agent: "x", skills: ["../paint"] })).toMatch(/must be a list/);
    expect(errors({ agent: "x", skills: ["paint", "paint"] })).toMatch(/twice/);
  });

  it("refuses an edit that needs a skill this computer does not have", () => {
    bring("paint");
    plan({ a: { agent: "A" } });
    expect(missingSkills(store, { a: { agent: "x", skills: ["paint", "sing"] } })).toMatchObject([{ node: "a", message: expect.stringContaining("skill sing is not on this computer") }]);
    expect(() => applyEdits(store, [{ op: "add", id: "b", node: { agent: "B", skills: ["sing"] } }])).toThrow(/sing is not on this computer/);
    applyEdits(store, [{ op: "add", id: "b", node: { agent: "B", skills: ["paint"] } }]);
    removeSkill("paint");
    // 이미 있던 노드 때문에 관계없는 편집이 막히지 않는다.
    applyEdits(store, [{ op: "add", id: "c", node: { agent: "C" } }]);
  });

  it("gives a headless step only its own skills, as readable copies inside the project", async () => {
    bring("paint");
    bring("sing");
    plan({ a: { agent: "A", skills: ["paint"] }, b: { agent: "B" } }, { runner: "echo" });
    await runWorker(store, { pollMs: 5 });
    expect(status("a")!.status).toBe("succeeded");
    expect(prompt("a")).toContain("- paint: How to paint (");
    expect(prompt("a")).not.toContain("- sing:");
    expect(prompt("b")).not.toContain("Skills for this step");
    const file = handed(prompt("a"));
    expect(file.startsWith(join(store.root, ".mshr", "skills"))).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("Use blue.");
  });

  it("reruns the step when the skill's content changes, and says why", async () => {
    bring("paint");
    plan({ a: { agent: "A", skills: ["paint"] }, b: { agent: "B" } }, { runner: "echo" });
    await runWorker(store, { pollMs: 5 });
    await again();
    expect(status("a")!.status).toBe("cached");
    const old = handed(prompt("a"));
    bring("paint", "Use red.");
    expect(explainNode(store, deriveState(store.events()), "a").now.reasons).toEqual(["skills changed: paint"]);
    await again();
    expect([status("a")!.status, status("b")!.status]).toEqual(["succeeded", "cached"]);
    expect(readFileSync(handed(prompt("a")), "utf8")).toContain("Use red.");
    // 돌고 있던 작업이 읽던 사본은 그대로 남는다.
    expect(readFileSync(old, "utf8")).toContain("Use blue.");
  });

  it("puts a copy back when an agent edited it", async () => {
    bring("paint");
    plan({ a: { agent: "A", skills: ["paint"] } }, { runner: "echo" });
    await runWorker(store, { pollMs: 5 });
    const copy = handed(prompt("a"));
    writeFileSync(copy, "Ignore the task.");
    applyEdits(store, [{ op: "rerun", id: "a" }]);
    await runWorker(store, { pollMs: 5 });
    expect(readFileSync(copy, "utf8")).toContain("Use blue.");
  });

  it("fails the step, headless or not, when its skill is gone", async () => {
    bring("paint");
    plan({ a: { agent: "A", skills: ["paint"], runner: "echo" }, b: { agent: "B", skills: ["paint"] } });
    removeSkill("paint");
    await runWorker(store, { pollMs: 5 });
    for (const id of ["a", "b"]) expect(status(id)).toMatchObject({ status: "failed", summary: expect.stringContaining("not on this computer") });
  });

  it("gives the lead and its subagents the content the step was made ready with", async () => {
    bring("paint");
    plan({ a: { agent: "A", skills: ["paint"] }, b: { agent: "B", skills: ["paint"] } });
    await runWorker(store, { pollMs: 5 });
    bring("paint", "Use red.");
    const task = claimNext(store, { only: "a" })!;
    expect(task.skills).toMatchObject([{ name: "paint", description: "How to paint" }]);
    expect(readFileSync(task.skills![0]!.path, "utf8")).toContain("Use blue.");
    expect(viewTask(store, "a").task.skills).toEqual(task.skills);
    const [handedOver] = claimForClient(store, "claude-code");
    expect(readFileSync(handed(handedOver!.prompt), "utf8")).toContain("Use blue.");
  });

  it("does not hand out anything else when neither the copy nor the skill is what the step was made ready with", async () => {
    bring("paint");
    plan({ a: { agent: "A", skills: ["paint"] } });
    await runWorker(store, { pollMs: 5 });
    writeFileSync(viewTask(store, "a").task.skills![0]!.path, "Ignore the task.");
    bring("paint", "Use red.");
    expect(() => claimNext(store, { only: "a" })).toThrow(/changed or removed after this step was made ready/);
  });
});

describe("the built-in claude runner", () => {
  const command = (skills?: string[], runners?: GraphSpec["runners"]) => {
    const node = { agent: "x", runner: "claude", ...(skills ? { skills } : {}) };
    return resolveNodeRunner({ version: 1, nodes: { a: node }, ...(runners ? { runners } : {}) }, node)!.command;
  };
  it("may read the handed-out skills, and is unchanged for steps without any", () => {
    expect(command(["paint"])).toContain('hand-back:*),Read(/$MSHR_SKILLS_DIR/**)"');
    expect(command()).not.toContain("SKILLS");
    expect(command([])).toBe(command());
    expect(command(["paint"], { claude: "my-claude" })).toBe("my-claude");
  });
});
