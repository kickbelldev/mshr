import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TIERS, modelChoice, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";

/**
 * Codex 커넥터: agent 노드를 Codex 서브에이전트로 처리한다. 서브에이전트는 Codex 앱과 CLI(/subagents)에 스레드로 보이고,
 * 끝날 때 직접 msh done/fail을 부른다.
 *
 * Codex는 서브에이전트를 띄울 때 모델을 고르는 것이 버전에 따라 안 될 수 있어, 모델 등급마다 사용자 정의 에이전트
 * (.codex/agents/*.toml)를 따로 둔다: 등급은 정의 파일의 model_reasoning_effort로 정해진다.
 */

export const AGENTS = { default: "mshr_step", fast: "mshr_step_fast", deep: "mshr_step_deep" } as const;
export const TIERS = CLIENT_TIERS.codex;

const agentFile = (name: string) => `.codex/agents/${name}.toml`;

const INSTRUCTIONS = `You run exactly one step of a task graph managed by msh (mshr). The message you receive is the whole task:
the instruction, the results of the steps it depends on, and how to finish.

- Do only this step. Other steps run at the same time in the same directory, so change only the files this step needs.
- Do not run msh commands other than the msh done / msh fail call the message gives you at the end.
- Finish with that call even if the work turned out to be trivial. Until you do, later steps wait.
- Keep your final reply short: the same summary you passed to msh done.`;

function toml(name: string, effort?: string): string {
  return [
    `name = "${name}"`,
    `description = "Runs one step of an msh task graph and records the result with msh done.${effort ? ` Reasoning effort: ${effort}.` : ""}"`,
    ...(effort ? [`model_reasoning_effort = "${effort}"`] : []),
    `developer_instructions = """`,
    INSTRUCTIONS,
    `"""`,
    "",
  ].join("\n");
}

export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const c = modelChoice(task.model, TIERS);
  const tier = c.tier ?? "default";
  const name = AGENTS[tier];
  // 리드가 고른 종류가 먼저. 그 종류나 내장 worker는 등급 정의가 없으니 등급을 spawn 인자로 싣는다.
  const own = !ctx.subagent && existsSync(join(ctx.root, agentFile(name)));
  return {
    action: "spawn_agent",
    agent: ctx.subagent ?? (own ? name : "worker"),
    title: `msh ${task.id}`,
    ...(c.model ? { model: c.model } : {}),
    ...(!own && c.effort ? { reasoning_effort: c.effort } : {}),
    message: task.prompt,
  };
}

export const guide = `Codex: hand agent nodes to subagents so they show up as threads (app sidebar, /subagents in the CLI).

1. msh run, then msh wait.
2. When msh wait says "agent node ready": msh next --all --client codex --limit <free slots> --json
3. For every task in "tasks", spawn one subagent of the type in dispatch.agent and give it dispatch.message
   as its task, word for word. When dispatch.model or dispatch.reasoning_effort is present, set that model and
   reasoning effort on the spawn too. Spawn them all at once; they are independent and run in parallel.
4. If a spawn is refused, keep its dispatch and start it when a slot opens. When all slots are busy, wait for a subagent to finish before claiming more. Go back to msh wait. Each subagent calls msh done itself; downstream nodes start as soon as it does.
5. If a subagent finishes without calling msh done (msh status still shows the node held by the subagent),
   record it yourself with that task's claim token (a node that has since been taken over is not touched):
   msh done <id> --claim <tasks[].claim> --summary "<its reply>"   or   msh fail <id> --claim <tasks[].claim> --reason "..."

model: fast → ${AGENTS.fast} (low reasoning effort), deep → ${AGENTS.deep} (high), default → ${AGENTS.default}.
Install these agent types into the project: msh connect codex (until then, dispatch falls back to the built-in worker).
Subagents inherit your sandbox and approval settings, so msh must be allowed to write .mshr/ in the project.`;

const connector: ClientConnector = {
  name: "codex",
  description: "agent nodes run as Codex subagents, visible as threads in the app and CLI",
  dispatch,
  setupFiles: () => ({
    [agentFile(AGENTS.default)]: toml(AGENTS.default),
    [agentFile(AGENTS.fast)]: toml(AGENTS.fast, TIERS.fast.effort),
    [agentFile(AGENTS.deep)]: toml(AGENTS.deep, TIERS.deep.effort),
  }),
  guide,
  hint: (n) =>
    n > 1
      ? `Spawn ${n} subagents now, all at once (type dispatch.agent, task dispatch.message word for word, plus dispatch.model / dispatch.reasoning_effort when present), so they run in parallel. If all slots are busy, wait for a subagent to finish. Otherwise run msh wait.`
      : "Spawn one subagent (type dispatch.agent, task dispatch.message word for word, plus dispatch.model / dispatch.reasoning_effort when present). If all slots are busy, wait for a subagent to finish. Otherwise run msh wait.",
};

export default connector;
