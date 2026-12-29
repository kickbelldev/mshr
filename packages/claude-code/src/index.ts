import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TIERS, clientGuide, modelChoice, pickSubagent, type ModelTier, STEP_AGENT_INSTRUCTIONS, subagentTitle, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";
import { pluginSetup } from "./plugin-setup.js";

/**
 * Claude Code 커넥터: agent 노드를 Claude Code 서브에이전트(Agent 도구)로 처리한다.
 * 서브에이전트는 Claude Code 화면에 보이고, 끝날 때 직접 msh done/fail을 부른다.
 */

/**
 * 서브에이전트 정의 이름. 같은 정의를 두 곳에 싣는다:
 * msh connect claude-code가 프로젝트의 .claude/agents/에 쓰고 (이름 mshr-step),
 * mshr 플러그인이 agents/에 싣는다 (플러그인을 등록한 세션에만 mshr:mshr-step으로 보인다).
 */
export const AGENT_NAME = "mshr-step";
export const AGENT_FILE = `.claude/agents/${AGENT_NAME}.md`;
export const PLUGIN_AGENT = `mshr:${AGENT_NAME}`;

/** 모델 등급 → Agent 도구의 model 값. default는 지정하지 않는다 (서브에이전트 기본값 = 리드와 같은 모델). */
export const TIERS = CLIENT_TIERS.claude;

/** Agent 도구가 받는 model 값. 모델 이름을 직접 쓴 노드는 이름에 든 계열로 맞춘다 (claude-opus-... → opus). */
const FAMILIES = ["haiku", "sonnet", "opus"] as const;

export function agentModel(model: string | undefined): string | undefined {
  const c = modelChoice(model, TIERS);
  if (!c.model) return undefined;
  return FAMILIES.find((f) => c.model!.toLowerCase().includes(f));
}

const AGENT_MD = `---
name: ${AGENT_NAME}
description: Runs one step of an msh (mshr) task graph. The lead starts one per ready agent node with the prompt from msh next --all; the step records its own result with msh done.
---

${STEP_AGENT_INSTRUCTIONS}`;

/**
 * 노드를 맡길 서브에이전트 종류. 지금 세션에 등록된 종류는 Claude Code만 안다: 리드가 고른 종류(--subagent)가 먼저,
 * 다음은 프로젝트에 설치한 정의 (프로젝트에서 연 세션이면 늘 보인다), 둘 다 없으면 어디에나 있는 general-purpose
 * (프롬프트에 필요한 것이 다 들어 있다). 플러그인이 싣는 정의는 플러그인 등록이 세션마다 달라 짐작하지 않는다.
 */
export function subagentType(ctx: DispatchContext, tier: ModelTier = "default"): string {
  const picked = pickSubagent(ctx.subagent, tier);
  if (picked) return picked;
  if (existsSync(join(ctx.root, AGENT_FILE))) return AGENT_NAME;
  return "general-purpose";
}

export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const model = agentModel(task.model);
  const tier = model === "haiku" ? "fast" : model === "opus" ? "deep" : "default";
  if (task.model && task.model !== "default" && !model) {
    ctx.onNotice?.(`Model "${task.model}" could not be mapped to Claude Code's haiku/sonnet/opus models. Using the lead's default model.`);
  }
  return {
    tool: "Agent",
    subagent_type: subagentType(ctx, tier),
    description: subagentTitle(task),
    ...(model ? { model } : {}),
    run_in_background: true,
    prompt: task.prompt,
  };
}

export const guide = clientGuide(
  "claude-code",
  `Claude Code: hand agent nodes to subagents so they show up in the session.`,
  `If your Agent tool lists the ${PLUGIN_AGENT} subagent, add --subagent ${PLUGIN_AGENT} when claiming. For every task in "tasks", call the Agent tool with the fields of its "dispatch" (subagent_type, description,
   model when present, run_in_background, prompt). Send all of these Agent calls in ONE message so they run in parallel.`,
  `model: fast → haiku, deep → opus, default → same model as you.
Use --subagent fast=quick,deep=expert,default=regular to pick types per tier (haiku → fast, opus → deep, sonnet → default).
Missing tiers use the default entry, then the project or built-in agent. --subagent <type> picks one type for every task (the mshr plugin ships ${PLUGIN_AGENT}). Without it,
dispatch uses the project's ${AGENT_NAME} (msh connect claude-code installs it), else general-purpose.`,
);

const connector: ClientConnector = {
  name: "claude-code",
  description: "agent nodes run as Claude Code subagents (Agent tool), visible in the session",
  envMarkers: ["CLAUDECODE"],
  dispatch,
  setupFiles: () => ({ [AGENT_FILE]: AGENT_MD }),
  plugin: { dir: "plugin", agents: () => ({ [`${AGENT_NAME}.md`]: AGENT_MD }) },
  pluginSetup,
  guide,
  hint: (n) =>
    n > 1
      ? `Call the Agent tool ${n} times in ONE message (one call per task, with its dispatch fields), so the subagents run in parallel.`
      : "Call the Agent tool with the task's dispatch fields.",
};

export default connector;
