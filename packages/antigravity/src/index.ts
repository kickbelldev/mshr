import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TIERS, modelChoice, STEP_AGENT_INSTRUCTIONS, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";

/**
 * Google Antigravity 커넥터: agent 노드를 Antigravity 서브에이전트(invoke_subagent)로 처리한다.
 * 서브에이전트는 Antigravity 앱의 서브에이전트 패널과 CLI의 /agents에 보이고, 끝날 때 직접 msh done/fail을 부른다.
 *
 * Antigravity 서브에이전트의 모델은 정의 파일(.agents/agents/*.md)의 model 등급(inherit | flash | pro)으로 정해진다.
 * 띄울 때 모델을 고를 수 있는지는 문서에 없어서, Codex처럼 등급마다 정의를 따로 둔다.
 */

export const AGENTS = { default: "mshr-step", fast: "mshr-step-fast", deep: "mshr-step-deep" } as const;
export const TIERS = CLIENT_TIERS.antigravity;
/** 어디에나 있는 내장 서브에이전트: 부르는 에이전트와 같은 지시·도구를 가진 복제본. 프롬프트에 필요한 것이 다 들어 있다. */
export const BUILTIN = "self";

const agentFile = (name: string) => `.agents/agents/${name}.md`;

/** 정의 파일의 model 값. 모델 이름을 직접 쓴 노드는 이름에 든 등급으로 맞춘다 (gemini-...-flash → flash). 맞는 게 없으면 없음(inherit). */
const GRADES = ["flash", "pro"] as const;

export function agentModel(model: string | undefined): string | undefined {
  const c = modelChoice(model, TIERS);
  if (!c.model) return undefined;
  return GRADES.find((g) => c.model!.toLowerCase().includes(g));
}

function agentMd(name: string, model?: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: Runs one step of an msh (mshr) task graph and records the result with msh done.${model ? ` Model tier: ${model}.` : ""}`,
    // 리드가 노드마다 띄우는 용도: 사람이 대화 상대로 고를 일은 없다.
    "mainAgent: false",
    "subagent: true",
    ...(model ? [`model: ${model}`] : []),
    "---",
    "",
    STEP_AGENT_INSTRUCTIONS,
  ].join("\n");
}

/**
 * 노드를 맡길 서브에이전트 종류. 리드가 고른 종류(--subagent)가 먼저, 다음은 프로젝트에 설치한 등급별 정의,
 * 둘 다 없으면 내장 self. 리드가 고른 종류나 self는 등급 정의가 없으니 등급을 dispatch.model로 싣는다.
 */
export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const model = agentModel(task.model);
  const tier = modelChoice(task.model, TIERS).tier ?? "default";
  const name = AGENTS[tier];
  const own = !ctx.subagent && existsSync(join(ctx.root, agentFile(name)));
  return {
    tool: "invoke_subagent",
    agent: ctx.subagent ?? (own ? name : BUILTIN),
    title: `msh ${task.id}`,
    // msh가 노드마다 자기 worktree를 관리한다: Antigravity의 branch(별도 worktree)는 쓰지 않는다.
    workspace: "inherit",
    ...(!own && model ? { model } : {}),
    prompt: task.prompt,
  };
}

export const guide = `Antigravity: hand agent nodes to subagents so they show up in the subagent panel (app) and /agents (CLI).

1. msh run, then msh wait.
2. When msh wait says "agent node ready": msh next --all --client antigravity --limit <free slots> --json
3. For every task in "tasks", call invoke_subagent: the agent (role) in dispatch.agent, workspace "inherit",
   and dispatch.prompt as its initial prompt, word for word. When dispatch.model is present, ask for that model tier.
   Invoke them all at once; they are independent and run in parallel.
4. If an invocation is refused, keep its dispatch and start it when a slot opens. When all slots are busy, wait for a subagent to finish before claiming more. Go back to msh wait. Each subagent calls msh done itself; downstream nodes start as soon as it does.
5. If a subagent goes idle without calling msh done (msh status still shows the node held by the subagent),
   record it yourself with that task's claim token (a node that has since been taken over is not touched):
   msh done <id> --claim <tasks[].claim> --summary "<its reply>"   or   msh fail <id> --claim <tasks[].claim> --reason "..."

model: fast → ${AGENTS.fast} (flash), deep → ${AGENTS.deep} (pro), default → ${AGENTS.default} (same model as you).
Install these agents into the project: msh connect antigravity (until then, dispatch falls back to the built-in ${BUILTIN}).
Named subagent: --subagent <name> picks one you can invoke (dispatch then carries the tier in dispatch.model).
Subagents inherit your command permissions and sandbox, so msh must be allowed to run and to write .mshr/ in the project.`;

const connector: ClientConnector = {
  name: "antigravity",
  description: "agent nodes run as Antigravity subagents, visible in the app's subagent panel and /agents",
  envMarkers: ["ANTIGRAVITY_AGENT"],
  dispatch,
  setupFiles: () => ({
    [agentFile(AGENTS.default)]: agentMd(AGENTS.default),
    [agentFile(AGENTS.fast)]: agentMd(AGENTS.fast, TIERS.fast.model),
    [agentFile(AGENTS.deep)]: agentMd(AGENTS.deep, TIERS.deep.model),
  }),
  guide,
  hint: (n) =>
    n > 1
      ? `Call invoke_subagent ${n} times at once (agent dispatch.agent, workspace "inherit", initial prompt dispatch.prompt word for word, plus dispatch.model when present), so they run in parallel.`
      : 'Call invoke_subagent once (agent dispatch.agent, workspace "inherit", initial prompt dispatch.prompt word for word, plus dispatch.model when present).',
};

export default connector;
