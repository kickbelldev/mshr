import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import connector, { AGENT_FILE, agentModel } from "./index.js";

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
});
