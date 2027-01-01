import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import connector, { namesTask, taskName } from "./index.js";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "mshr-codex-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const task = { id: "impl", title: "Implement", claim: "tok", prompt: "do it\nmsh done impl", brief: "msh task impl", model: "deep" };

describe("codex connector", () => {
  it("keeps the effort for explicit and fallback mappings", () => {
    expect(connector.dispatch(task, { root, subagent: { deep: "expert" } })).toMatchObject({ agent: "expert", reasoning_effort: "high" });
    expect(connector.dispatch(task, { root, subagent: { default: "regular" } })).toMatchObject({ agent: "regular", reasoning_effort: "high" });
  });

  it("falls back to the built-in worker agent until the agent types are installed", () => {
    expect(connector.dispatch(task, { root })).toEqual({
      action: "spawn_agent",
      agent: "worker",
      task_name: "impl_ced2_1a76",
      fork_turns: "none",
      title: "msh impl: Implement",
      reasoning_effort: "high",
      message: task.brief,
    });
  });

  it("writes one agent type per model tier and dispatches to the matching one", () => {
    const files = connector.setupFiles();
    expect(Object.keys(files).sort()).toEqual([".codex/agents/mshr_step.toml", ".codex/agents/mshr_step_deep.toml", ".codex/agents/mshr_step_fast.toml"]);
    expect(files[".codex/agents/mshr_step_deep.toml"]).toContain('model_reasoning_effort = "high"');
    expect(files[".codex/agents/mshr_step.toml"]).not.toContain("model_reasoning_effort");
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    expect(connector.dispatch(task, { root })).toMatchObject({ agent: "mshr_step_deep" });
    expect(connector.dispatch({ ...task, model: undefined }, { root })).toMatchObject({ agent: "mshr_step" });
    expect(connector.dispatch(task, { root })).not.toHaveProperty("reasoning_effort");
  });

  it("names each subagent after its task, with the only letters Codex takes", () => {
    const name = (id: string, claim = "tok") => taskName({ id, claim });
    for (const id of ["cart-page", "Cart.Page", "장바구니", "a".repeat(90)]) {
      expect(name(id)).toMatch(/^[a-z0-9_]{1,60}$/);
      expect(namesTask(name(id), id)).toBe(true);
    }
    // 한 대화에서 같은 이름을 다시 쓸 수 없어 배정마다 다르다.
    expect(name("cart-page", "again")).not.toBe(name("cart-page"));
    expect(namesTask(name("cart-page"), "cart_page")).toBe(false);
    expect(namesTask("cart_page", "cart-page")).toBe(false);
    expect(namesTask("", "cart-page")).toBe(false);
  });

  it("uses the agent type the lead picked, carrying the tier as spawn settings", () => {
    for (const rel of Object.keys(connector.setupFiles())) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), "x");
    }
    expect(connector.dispatch(task, { root, subagent: "my_agent" })).toMatchObject({ agent: "my_agent", reasoning_effort: "high" });
  });
});
