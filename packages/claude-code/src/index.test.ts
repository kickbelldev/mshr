import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import connector, { AGENT_FILE, PLUGIN_AGENT, agentModel } from "./index.js";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "mshr-cc-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const task = { id: "impl", title: "Implement", claim: "tok", prompt: "do it\nmsh done impl", brief: "msh task impl", model: "fast" };

describe("claude-code connector", () => {
  it.each([
    ["fast", "quick"], ["claude-3-haiku", "quick"], ["claude-opus-5", "heavy"],
    ["claude-sonnet-5", "regular"], ["default", "regular"],
  ])("uses the subagent for the model family of %s", (model, agent) => {
    const subagent = { fast: "quick", default: "regular", deep: "heavy" };
    expect(connector.dispatch({ ...task, model }, { root, subagent }).subagent_type).toBe(agent);
  });

  it("dispatches a node as a background Agent call, with the model tier mapped", () => {
    expect(connector.dispatch(task, { root })).toEqual({
      tool: "Agent",
      subagent_type: "general-purpose",
      description: "msh impl: Implement",
      model: "haiku",
      run_in_background: true,
      prompt: task.brief,
    });
    expect(connector.dispatch({ ...task, model: undefined }, { root })).not.toHaveProperty("model");
    expect(agentModel("deep")).toBe("opus");
    expect(agentModel("claude-sonnet-5-5")).toBe("sonnet");
    expect(agentModel("something-else")).toBeUndefined();
  });

  it("uses the named subagent once msh connect installed it", () => {
    const files = connector.setupFiles();
    expect(Object.keys(files)).toEqual([AGENT_FILE]);
    expect(files[AGENT_FILE]).toMatch(/^---\nname: mshr-step\n/);
    mkdirSync(dirname(join(root, AGENT_FILE)), { recursive: true });
    writeFileSync(join(root, AGENT_FILE), files[AGENT_FILE]!);
    expect(connector.dispatch(task, { root }).subagent_type).toBe("mshr-step");
  });

  it("uses the subagent type the lead picked, and never guesses the plugin's", () => {
    // 플러그인이 정의를 싣지만, 지금 세션에 등록됐는지는 리드만 안다: 리드가 고르지 않으면 쓰지 않는다.
    expect(connector.dispatch(task, { root }).subagent_type).toBe("general-purpose");
    expect(connector.plugin?.dir).toBe("plugin");
    expect(connector.plugin!.agents()).toEqual({ "mshr-step.md": connector.setupFiles()[AGENT_FILE] });
    expect(connector.dispatch(task, { root, subagent: PLUGIN_AGENT }).subagent_type).toBe("mshr:mshr-step");
    // 리드가 고른 것이 프로젝트 정의보다 먼저다.
    mkdirSync(dirname(join(root, AGENT_FILE)), { recursive: true });
    writeFileSync(join(root, AGENT_FILE), "custom");
    expect(connector.dispatch(task, { root }).subagent_type).toBe("mshr-step");
    expect(connector.dispatch(task, { root, subagent: PLUGIN_AGENT }).subagent_type).toBe("mshr:mshr-step");
  });
});
