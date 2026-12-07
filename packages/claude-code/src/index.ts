import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TIERS, modelChoice, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";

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

You run exactly one step of a task graph managed by msh. The prompt you receive is the whole task:
the instruction, the results of the steps it depends on, and how to finish.

- Do only this step. Other steps run at the same time in the same directory, so change only the files this step needs.
- Do not run msh commands other than the msh done / msh fail call the prompt gives you at the end.
- Finish with that call even if the work turned out to be trivial. Until you do, later steps wait.
- Keep your final reply short: the same summary you passed to msh done.
`;

/**
 * 노드를 맡길 서브에이전트 종류. 지금 세션에 등록된 종류는 Claude Code만 안다: 리드가 고른 종류(--subagent)가 먼저,
 * 다음은 프로젝트에 설치한 정의 (프로젝트에서 연 세션이면 늘 보인다), 둘 다 없으면 어디에나 있는 general-purpose
 * (프롬프트에 필요한 것이 다 들어 있다). 플러그인이 싣는 정의는 플러그인 등록이 세션마다 달라 짐작하지 않는다.
 */
export function subagentType(ctx: DispatchContext): string {
  if (ctx.subagent) return ctx.subagent;
  if (existsSync(join(ctx.root, AGENT_FILE))) return AGENT_NAME;
  return "general-purpose";
}

export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const model = agentModel(task.model);
  return {
    tool: "Agent",
    subagent_type: subagentType(ctx),
    description: `msh ${task.id}`,
    ...(model ? { model } : {}),
    run_in_background: true,
    prompt: task.prompt,
  };
}

export const guide = `Claude Code: hand agent nodes to subagents so they show up in the session.

1. msh run, then msh wait.
2. When msh wait says "agent node ready": msh next --all --client claude-code --limit <free slots> --json
   If your Agent tool lists the ${PLUGIN_AGENT} subagent (the mshr plugin ships it), add --subagent ${PLUGIN_AGENT}.
3. For every task in "tasks", call the Agent tool with the fields of its "dispatch" (subagent_type, description,
   model when present, run_in_background, prompt). Send all of these Agent calls in ONE message so they run in parallel.
4. If a spawn is refused, keep its dispatch and start it when a slot opens. When all slots are busy, wait for a subagent to finish before claiming more. Go back to msh wait. Each subagent calls msh done itself; downstream nodes start as soon as it does.
5. If a subagent finishes without calling msh done (msh status still shows the node held by the subagent),
   record it yourself with that task's claim token (a node that has since been taken over is not touched):
   msh done <id> --claim <tasks[].claim> --summary "<its reply>"   or   msh fail <id> --claim <tasks[].claim> --reason "..."

model: fast → haiku, deep → opus, default → same model as you.
Named subagent: --subagent <type> picks one your Agent tool lists (the mshr plugin ships ${PLUGIN_AGENT}). Without it,
dispatch uses the project's ${AGENT_NAME} (msh connect claude-code installs it), else general-purpose.`;

const connector: ClientConnector = {
  name: "claude-code",
  description: "agent nodes run as Claude Code subagents (Agent tool), visible in the session",
  dispatch,
  setupFiles: () => ({ [AGENT_FILE]: AGENT_MD }),
  pluginAgents: () => ({ [`${AGENT_NAME}.md`]: AGENT_MD }),
  guide,
  hint: (n) =>
    n > 1
      ? `Call the Agent tool ${n} times in ONE message (one call per task, with its dispatch fields), so the subagents run in parallel. If all slots are busy, wait for a subagent to finish. Otherwise run msh wait.`
      : "Call the Agent tool with the task's dispatch fields. If all slots are busy, wait for a subagent to finish. Otherwise run msh wait.",
};

export default connector;
