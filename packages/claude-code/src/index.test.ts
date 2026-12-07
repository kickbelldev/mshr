import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import connector, { AGENT_FILE, PLUGIN_AGENT_FILE, agentModel } from "./index.js";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "mshr-cc-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const task = { id: "impl", title: "Implement", claim: "tok", prompt: "do it\nmsh done impl", model: "fast" };

describe("claude-code connector", () => {
  it("dispatches a node as a background Agent call, with the model tier mapped", () => {
    expect(connector.dispatch(task, { root })).toEqual({
      tool: "Agent",
      subagent_type: "general-purpose",
      description: "msh impl",
      model: "haiku",
      run_in_background: true,
      prompt: task.prompt,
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

  it("uses the subagent the mshr plugin ships when msh runs from the plugin, under the plugin's name", () => {
    const plugin = { root: join(root, "plugin"), name: "mshr" };
    // 플러그인이 정의를 싣지 않았으면 쓰지 않는다.
    expect(connector.dispatch(task, { root, plugin }).subagent_type).toBe("general-purpose");
    const files = connector.pluginFiles!();
    expect(Object.keys(files)).toEqual([PLUGIN_AGENT_FILE]);
    expect(files[PLUGIN_AGENT_FILE]).toBe(connector.setupFiles()[AGENT_FILE]);
    mkdirSync(join(plugin.root, "agents"), { recursive: true });
    writeFileSync(join(plugin.root, PLUGIN_AGENT_FILE), files[PLUGIN_AGENT_FILE]!);
    expect(connector.dispatch(task, { root, plugin }).subagent_type).toBe("mshr:mshr-step");
    // 프로젝트에 설치한 정의(사용자가 고쳤을 수 있다)가 플러그인 것보다 먼저다.
    mkdirSync(dirname(join(root, AGENT_FILE)), { recursive: true });
    writeFileSync(join(root, AGENT_FILE), "custom");
    expect(connector.dispatch(task, { root, plugin }).subagent_type).toBe("mshr-step");
  });
});
