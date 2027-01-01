import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TIERS, clientGuide, modelChoice, pickSubagent, STEP_AGENT_INSTRUCTIONS, subagentTitle, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";
import { pluginSetup } from "./plugin-setup.js";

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

function toml(name: string, effort?: string): string {
  return [
    `name = "${name}"`,
    `description = "Runs one step of an msh task graph and records the result with msh done.${effort ? ` Reasoning effort: ${effort}.` : ""}"`,
    ...(effort ? [`model_reasoning_effort = "${effort}"`] : []),
    `developer_instructions = """`,
    STEP_AGENT_INSTRUCTIONS.trimEnd(),
    `"""`,
    "",
  ].join("\n");
}

const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 4);
const stem = (id: string) => `${id.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "task"}_${short(id)}`;

/**
 * 서브에이전트의 task_name. 요즘 모델(multi-agent v2)은 맡긴 말을 암호로 남겨, 서브에이전트가 어느 작업을 하는지 Codex의 기록에서
 * 알 수 있는 것이 이 이름뿐이다. 소문자·숫자·밑줄만 되고 한 대화에서 다시 쓸 수 없어, 작업을 가리는 글자와 배정을 가리는 글자를 붙인다.
 */
export const taskName = ({ id, claim }: Pick<ClientTask, "id" | "claim">): string => `${stem(id)}_${short(claim)}`;
/** 그 작업을 맡은 서브에이전트의 이름인가. */
export const namesTask = (name: string, id: string): boolean => name.slice(0, -5) === stem(id) && /_[0-9a-f]{4}$/.test(name);

export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const c = modelChoice(task.model, TIERS);
  const tier = c.tier ?? "default";
  const name = AGENTS[tier];
  // 리드가 고른 종류가 먼저. 그 종류나 내장 worker는 등급 정의가 없으니 등급을 spawn 인자로 싣는다.
  const picked = pickSubagent(ctx.subagent, tier);
  const own = !picked && existsSync(join(ctx.root, agentFile(name)));
  return {
    action: "spawn_agent",
    agent: picked ?? (own ? name : "worker"),
    task_name: taskName(task),
    // 적지 않으면 리드의 대화를 통째로 물려받는다. 할 일은 msh가 다 주므로 읽는 값만 늘고, 리뷰어는 리드의 생각을 본 채 시작한다.
    fork_turns: "none",
    title: subagentTitle(task),
    ...(c.model ? { model: c.model } : {}),
    ...(!own && c.effort ? { reasoning_effort: c.effort } : {}),
    message: task.brief,
  };
}

export const guide = clientGuide(
  "codex",
  `Codex: hand agent nodes to subagents so they show up as threads (app sidebar, /subagents in the CLI).`,
  `For every task in "tasks", spawn one subagent of the type in dispatch.agent and give it dispatch.message
   as its task, word for word. If the spawn tool takes a task_name, use dispatch.task_name exactly: it is how
   the user's screen finds what the subagent is doing. If it takes fork_turns, pass dispatch.fork_turns ("none"): the step
   gets everything it needs from msh, and your history would only slow it down. When dispatch.model or dispatch.reasoning_effort is present, set that model and
   reasoning effort on the spawn too. Spawn them all at once; they are independent and run in parallel.`,
  `model: fast → ${AGENTS.fast} (low reasoning effort), deep → ${AGENTS.deep} (high), default → ${AGENTS.default}.
Use --subagent <type> for all nodes or --subagent fast=quick,deep=expert,default=regular per tier. Missing tiers use the default entry, then the installed type or worker.
Install these agent types into the project: msh connect codex (until then, dispatch falls back to the built-in worker).
Subagents inherit your sandbox and approval settings, so msh must be allowed to write .mshr/ in the project.`,
);

const connector: ClientConnector = {
  name: "codex",
  description: "agent nodes run as Codex subagents, visible as threads in the app and CLI",
  // CODEX_SANDBOX는 샌드박스 안에서, CODEX_THREAD_ID는 늘 남는다.
  envMarkers: ["CODEX_SANDBOX", "CODEX_THREAD_ID"],
  dispatch,
  setupFiles: () => ({
    [agentFile(AGENTS.default)]: toml(AGENTS.default),
    [agentFile(AGENTS.fast)]: toml(AGENTS.fast, TIERS.fast.effort),
    [agentFile(AGENTS.deep)]: toml(AGENTS.deep, TIERS.deep.effort),
  }),
  pluginSetup,
  guide,
  hint: (n) =>
    n > 1
      ? `Spawn ${n} subagents now, all at once (type dispatch.agent, name dispatch.task_name, fork_turns none, task dispatch.message word for word, plus dispatch.model / dispatch.reasoning_effort when present), so they run in parallel.`
      : "Spawn one subagent (type dispatch.agent, name dispatch.task_name, fork_turns none, task dispatch.message word for word, plus dispatch.model / dispatch.reasoning_effort when present).",
};

export default connector;
