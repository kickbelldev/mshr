import { describe, expect, it } from "vitest";
import connector, { dispatch, mshInvocation, providerFromEnv, requestId, selectModel, t3Role } from "./index.js";

const root = "/proj";
const task = { id: "impl", title: "Implement it", claim: "tok", prompt: "do it\nmsh done impl", model: "fast", role: "dev" };
const claude = { env: { CLAUDECODE: "1", T3CODE_THREAD_ID: "th" }, msh: "/node /msh.mjs" };
const codex = { env: { CODEX_THREAD_ID: "c", T3CODE_THREAD_ID: "th" }, msh: "/node /msh.mjs" };

describe("t3code connector", () => {
  it("uses the identified lead client even when other markers exist", () => {
    const notices: string[] = [];
    const ctx = { root, ...claude, onNotice: (message: string) => notices.push(message) };
    const out = dispatch(task, { ...ctx, leadClient: "codex" });
    expect(out).not.toHaveProperty("selection");
    expect(out.arguments).toMatchObject({ target: { options: [{ id: "reasoningEffort", value: "low" }] } });
    expect(dispatch(task, { ...ctx, leadClient: "antigravity" }).arguments).not.toHaveProperty("target");
    expect(notices).toEqual([expect.stringMatching(/fast.*provider/i)]);
    expect(providerFromEnv({ CLAUDECODE: "true" })).toBe("claudeAgent");
  });

  it("dispatches a node as an async delegate_task in the shared checkout, deduplicated by its claim", () => {
    expect(dispatch(task, { root, ...claude, includeSelection: true })).toEqual({
      tool: "delegate_task",
      server: "t3-code",
      arguments: {
        task: "do it\nmsh done impl\n\nIf `msh` is not found in your shell, run it as: /node /msh.mjs\n",
        title: "msh impl: Implement it",
        role: "implementation",
        isolation: "shared",
        mode: "async",
        clientRequestId: requestId("tok"),
        // 등급은 리드 프로바이더(Claude)의 추론 강도 옵션으로. 프로바이더와 모델은 T3가 리드 것을 물려준다.
        target: { options: [{ id: "effort", value: "low" }] },
      },
      // 리드 없는 워크플로용: 같은 선택을 provider·모델까지 채운 것.
      selection: { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "low" }] },
    });
  });

  it("maps tiers to each provider's own effort option, and leaves default nodes on the lead's settings", () => {
    expect((dispatch({ ...task, model: "deep" }, { root, ...codex }).arguments as { target: unknown }).target).toEqual({
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(dispatch({ ...task, model: undefined }, { root, ...claude }).arguments).not.toHaveProperty("target");
    // 리드 프로바이더를 모르면 옵션 id도 모른다: 등급을 싣지 않는다.
    expect(dispatch(task, { root, env: {}, msh: "m" }).arguments).not.toHaveProperty("target");
  });

  it("passes model names through and switches provider with --provider", () => {
    expect((dispatch({ ...task, model: "claude-sonnet-5-5" }, { root, ...claude }).arguments as { target: unknown }).target).toEqual({
      model: "claude-sonnet-5-5",
    });
    // Claude 리드가 codex에 맡긴다: 리드의 모델은 맞지 않으니 codex 기본 모델, 등급은 codex 옵션으로.
    expect((dispatch(task, { root, provider: "codex", ...claude }).arguments as { target: unknown }).target).toEqual({
      providerInstanceId: "codex",
      model: "gpt-6-astra",
      options: [{ id: "reasoningEffort", value: "low" }],
    });
    // 같은 프로바이더를 고르면 리드의 모델을 그대로 둔다.
    expect((dispatch(task, { root, provider: "claudeAgent", ...claude }).arguments as { target: unknown }).target).toEqual({
      providerInstanceId: "claudeAgent",
      options: [{ id: "effort", value: "low" }],
    });
  });

  it("derives the request id from the claim without showing it", () => {
    expect(requestId("tok")).toMatch(/^mshr-[0-9a-f]{32}$/);
    expect(requestId("tok")).toBe(requestId("tok"));
    expect(requestId("tok")).not.toContain("tok");
  });

  it("decides the T3 provider and model once, for every call path", () => {
    // 사용자 정의 인스턴스: 모델을 모르면 채운 선택은 없다 (provider를 버리지 않고 null로 알린다).
    const custom = dispatch({ ...task, model: undefined }, { root, provider: "my-claude", includeSelection: true, env: {}, msh: "m" });
    expect((custom.arguments as { target: unknown }).target).toEqual({ providerInstanceId: "my-claude" });
    expect(custom.selection).toBeNull();
    // 모델을 주면 provider와 함께 그대로 간다.
    expect(selectModel(undefined, { provider: "my-claude", env: { MSHR_T3_MODEL: "claude-x" }, complete: true })).toEqual({ instanceId: "my-claude", model: "claude-x" });
    expect(selectModel("deep", { env: { MSHR_T3_PROVIDER: "codex" }, complete: true })).toEqual({
      instanceId: "codex",
      model: "gpt-6-astra",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(() => selectModel(undefined, { env: {}, complete: true })).toThrow(/MSHR_T3_PROVIDER/);
    expect(() => selectModel(undefined, { provider: "my-claude", env: {}, complete: true })).toThrow(/MSHR_T3_MODEL/);
  });

  it("maps free-form mshr roles onto T3 roles only when they clearly match", () => {
    expect(t3Role("review")).toBe("review");
    expect(t3Role("QA")).toBe("test");
    expect(t3Role("backend")).toBeUndefined();
    expect(dispatch({ ...task, role: "backend" }, { root, ...claude }).arguments).not.toHaveProperty("role");
  });

  it("knows the lead's provider from its shell and how to run this msh from a child", () => {
    expect(providerFromEnv({ CLAUDECODE: "1" })).toBe("claudeAgent");
    expect(providerFromEnv({ CODEX_SANDBOX: "seatbelt" })).toBe("codex");
    expect(providerFromEnv({})).toBeUndefined();
    expect(mshInvocation(["node", "/a b/msh.mjs"], "/usr/bin/node")).toBe("/usr/bin/node '/a b/msh.mjs'");
  });

  it("installs nothing, releases refused delegations and ends the turn while children run", () => {
    expect(connector.setupFiles()).toEqual({});
    expect(connector.hint(2)).toMatch(/delegate_task 2 times/);
    expect(connector.waitHint).toMatch(/refuses a task, run that task's releaseCommand/);
    expect(connector.waitHint).toMatch(/end your turn/);
    expect(connector.guide).toContain(connector.waitHint);
    // 완료 복구는 공통 안내 (자식 프롬프트의 done/fail 명령과 결과 파일).
    expect(connector.guide).toMatch(/use the done or fail command in its task prompt/);
    expect(connector.guide).toMatch(/mshr_map/);
  });
});
