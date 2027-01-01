import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import connector, { agentModel } from "./index.js";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "mshr-antigravity-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const task = { id: "impl", title: "Implement", claim: "tok", prompt: "do it\nmsh done impl", brief: "msh task impl", model: "deep" };
const install = () => {
  for (const [rel, body] of Object.entries(connector.setupFiles())) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
};

describe("antigravity connector", () => {
  it("lets an exact tier definition supply the model and reports the tier for a fallback", () => {
    install();
    const exact = connector.dispatch(task, { root, subagent: { deep: "expert" } });
    expect(exact.agent).toBe("expert");
    expect(exact).not.toHaveProperty("model");
    expect(connector.dispatch(task, { root, subagent: { default: "regular" } })).toMatchObject({ agent: "regular", model: "pro" });
    expect(connector.dispatch(task, { root, subagent: { fast: "quick" } }).agent).toBe("mshr-step-deep");
  });

  it("falls back to the built-in self subagent until the agents are installed, carrying the tier", () => {
    expect(connector.dispatch(task, { root })).toEqual({
      tool: "invoke_subagent",
      agent: "self",
      title: "msh impl: Implement",
      workspace: "inherit",
      model: "pro",
      prompt: task.brief,
    });
    expect(connector.dispatch({ ...task, model: undefined }, { root })).not.toHaveProperty("model");
  });

  it("writes one agent per model tier and dispatches to the matching one", () => {
    const files = connector.setupFiles();
    expect(Object.keys(files).sort()).toEqual([".agents/agents/mshr-step-deep.md", ".agents/agents/mshr-step-fast.md", ".agents/agents/mshr-step.md"]);
    expect(files[".agents/agents/mshr-step-deep.md"]).toMatch(/^---\nname: mshr-step-deep\n[\s\S]*\nmodel: pro\n---\n/);
    expect(files[".agents/agents/mshr-step-fast.md"]).toContain("\nmodel: flash\n");
    expect(files[".agents/agents/mshr-step.md"]).not.toContain("\nmodel:");
    expect(files[".agents/agents/mshr-step.md"]).toContain("mainAgent: false");
    install();
    expect(connector.dispatch(task, { root })).toMatchObject({ agent: "mshr-step-deep" });
    expect(connector.dispatch({ ...task, model: "fast" }, { root })).toMatchObject({ agent: "mshr-step-fast" });
    expect(connector.dispatch({ ...task, model: undefined }, { root })).toMatchObject({ agent: "mshr-step" });
    expect(connector.dispatch(task, { root })).not.toHaveProperty("model");
  });

  it.each(["my-agent", "mshr-step", "mshr:mshr-step", "team-mshr-step", "mshr:mshr-step-fast"])(
    "preserves the explicit name %s even when a different tier is installed",
    (subagent) => {
      install();
      expect(connector.dispatch(task, { root, subagent })).toMatchObject({ agent: subagent, model: "pro" });
    },
  );

  it("ships the same tier definitions in its own plugin folder", () => {
    expect(connector.plugin?.dir).toBe("plugin-antigravity");
    const files = connector.setupFiles();
    for (const [name, content] of Object.entries(connector.plugin!.agents())) expect(files[`.agents/agents/${name}`]).toBe(content);
  });

  it("maps model names to Antigravity's tiers by family", () => {
    install();
    expect(connector.dispatch({ ...task, model: "gemini-3-flash" }, { root })).toMatchObject({ agent: "mshr-step-fast" });
    expect(connector.dispatch({ ...task, model: "Gemini-3-Pro-Preview" }, { root })).toMatchObject({ agent: "mshr-step-deep" });
    expect(agentModel("gemini-3-flash")).toBe("flash");
    expect(agentModel("Gemini-3-Pro-Preview")).toBe("pro");
    expect(agentModel("my-provider-default")).toBeUndefined();
    expect(agentModel("projects/pro/locations/us/models/custom")).toBeUndefined();
    expect(agentModel("projects/acme/models/gemini-3-flash")).toBe("flash");
    expect(agentModel("some-other-model")).toBeUndefined();
    expect(agentModel("default")).toBeUndefined();
  });
});
