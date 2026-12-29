import { existsSync } from "node:fs";
import { join } from "node:path";
import { clientGuide, modelChoice, pickSubagent, STEP_AGENT_INSTRUCTIONS, subagentTitle, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";
import { pluginSetup } from "./plugin-setup.js";

/**
 * Google Antigravity 커넥터: agent 노드를 Antigravity 서브에이전트(invoke_subagent)로 처리한다.
 * 서브에이전트는 Antigravity 앱의 서브에이전트 패널과 CLI의 /agents에 보이고, 끝날 때 직접 msh done/fail을 부른다.
 *
 * Antigravity 서브에이전트의 모델은 정의 파일(.agents/agents/*.md)의 model 등급(inherit | flash | pro)으로 정해진다.
 * invoke_subagent의 호출 인자는 모델을 지정하지 않으므로 등급마다 정의를 따로 둔다.
 */

export const AGENTS = { default: "mshr-step", fast: "mshr-step-fast", deep: "mshr-step-deep" } as const;
export const TIERS = { fast: { model: "flash" }, deep: { model: "pro" } } as const;
/** 어디에나 있는 내장 서브에이전트: 부르는 에이전트와 같은 지시·도구를 가진 복제본. 프롬프트에 필요한 것이 다 들어 있다. */
export const BUILTIN = "self";

const agentFile = (name: string) => `.agents/agents/${name}.md`;

/** 정의 파일의 model 값. 모델 이름을 직접 쓴 노드는 이름에 든 등급으로 맞춘다 (gemini-...-flash → flash). 맞는 게 없으면 없음(inherit). */
const MODEL_TIERS = ["fast", "deep"] as const;

function agentProfile(model: string | undefined) {
  const choice = modelChoice(model, TIERS);
  const parts = choice.model?.toLowerCase().split("/").pop()?.split(/[^a-z0-9]+/);
  const tier = choice.tier ?? MODEL_TIERS.find((tier) => parts?.includes(TIERS[tier].model)) ?? "default";
  return { tier, name: AGENTS[tier], model: tier === "default" ? undefined : TIERS[tier].model };
}

export function agentModel(model: string | undefined): string | undefined {
  return agentProfile(model).model;
}

function agentMd(name: string, model?: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: Runs one step of an msh (mshr) task graph and records the result with msh done.${model ? ` Uses the ${model} model tier.` : ""}`,
    // 리드가 노드마다 띄우는 용도: 사람이 대화 상대로 고를 일은 없다.
    "mainAgent: false",
    "subagent: true",
    "tools: [read_file, edit_file, write_file, run_command, manage_task]",
    ...(model ? [`model: ${model}`] : []),
    "---",
    "",
    STEP_AGENT_INSTRUCTIONS,
  ].join("\n");
}

/** 명시한 이름을 그대로 사용한다. 자동 배정은 설치된 등급별 정의를 확인하고, 없으면 self를 쓴다. */
export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const { tier, name, model } = agentProfile(task.model);
  if (task.model && task.model !== "default" && !model) {
    ctx.onNotice?.(`Model "${task.model}" could not be mapped to Antigravity's flash/pro tiers. Using the default (inherit) tier.`);
  }
  const picked = pickSubagent(ctx.subagent, tier);
  const exactTier = typeof ctx.subagent === "object" && ctx.subagent[tier] !== undefined;
  const own = !picked && existsSync(join(ctx.root, agentFile(name)));
  return {
    tool: "invoke_subagent",
    agent: picked ?? (own ? name : BUILTIN),
    title: subagentTitle(task),
    // msh가 노드마다 자기 worktree를 관리한다: Antigravity의 branch(별도 worktree)는 쓰지 않는다.
    workspace: "inherit",
    ...(!own && !exactTier && model ? { model } : {}),
    prompt: task.prompt,
  };
}

/** 등급별 정의 (msh connect가 프로젝트에 쓰고, mshr 플러그인이 agents/에 싣는다). */
const definitions = (path: (name: string) => string) => ({
  [path(AGENTS.default)]: agentMd(AGENTS.default),
  [path(AGENTS.fast)]: agentMd(AGENTS.fast, TIERS.fast.model),
  [path(AGENTS.deep)]: agentMd(AGENTS.deep, TIERS.deep.model),
});

const invokeHint = "Call invoke_subagent once with a Subagents array. For each task, set TypeName to dispatch.agent, Role to dispatch.title, Workspace to dispatch.workspace and Prompt to dispatch.prompt verbatim.";

export const guide = clientGuide(
  "antigravity",
  `Antigravity: hand agent nodes to subagents so they show up in the subagent panel (app) and /agents (CLI).`,
  invokeHint,
  `model: fast → ${AGENTS.fast} (flash), deep → ${AGENTS.deep} (pro), default → ${AGENTS.default} (same model as you).
Install these agents into the project: msh connect antigravity (until then, dispatch falls back to the built-in ${BUILTIN}).
To use a plugin agent, pass its exact name as listed with --subagent <name>. This selects that agent for every node in the batch.
Use --subagent fast=quick,deep=expert,default=regular to select definitions by tier. An exact match supplies its model.
A missing tier uses the default entry, then the project agent or self. For a single name, a default fallback or self, dispatch.model records the requested tier.
Subagents inherit your command permissions and sandbox, so msh must be allowed to run and to write .mshr/ in the project.`,
);

const connector: ClientConnector = {
  name: "antigravity",
  description: "agent nodes run as Antigravity subagents, visible in the app's subagent panel and /agents",
  envMarkers: ["ANTIGRAVITY_AGENT"],
  dispatch,
  setupFiles: () => definitions(agentFile),
  // Claude Code도 plugin/agents/*.md를 읽는데 형식(tools 이름 등)이 달라, Antigravity 플러그인은 폴더를 따로 쓴다.
  plugin: { dir: "plugin-antigravity", agents: () => definitions((name) => `${name}.md`) },
  pluginSetup,
  guide,
  hint: () => invokeHint,
};

export default connector;
