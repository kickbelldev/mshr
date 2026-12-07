import { createHash } from "node:crypto";
import { CLIENT_TIERS, modelChoice, shellQuote, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";
import { DEFAULT_MODELS, EFFORT_OPTIONS, THREAD_ENV, providerFromEnv } from "./provider.js";

export { DEFAULT_MODELS, EFFORT_OPTIONS, PROVIDER_IDS, THREAD_ENV, providerFromEnv } from "./provider.js";
export { WORKFLOW_FILE, WORKFLOW_NAME, startCommand, workflowSource, workflowsDir } from "./workflow.js";

/**
 * T3 Code 커넥터: T3 Code 스레드 안에서 일하는 리드가 agent 노드를 T3 Code의 위임 스레드(delegate_task)로 넘긴다.
 * T3 Code는 스레드·프로바이더·자식 스레드를 스스로 관리하는 메타 하네스라서, mshr는 그래프(무엇을 언제)만 정하고
 * 실제로 띄우고 보여 주고 승인을 받는 일은 T3의 오케스트레이션에 맡긴다.
 *
 * - 자식 스레드는 T3 화면 오른쪽 패널에 탭으로 보이고, 사람이 그 스레드에서 끼어들 수 있다. 끝나면 T3가 부모(리드) 스레드를 깨운다.
 * - 자식은 끝날 때 직접 msh done/fail을 부른다 (프롬프트 끝의 명령, -C/-g 박힘). 그래프 상태는 늘 mshr 한 곳에 있다.
 * - 노드마다 다른 프로바이더를 쓸 수 있다: --subagent <provider 인스턴스 id> (예: Claude 리드가 codex에 맡김).
 * - 자식 권한은 부모 스레드를 넘을 수 없다 (T3 규칙). 자식 셸에는 msh 환경 변수가 없다.
 *
 * delegate_task 입력 모양: t3 contracts orchestratorMcp.ts OrchestratorMcpDelegateTaskInput
 * (task, title, role, target{providerInstanceId, model, options}, isolation shared|worktree, mode async|wait, clientRequestId).
 */

export const TOOL = "delegate_task";
/** T3 Code가 자기 MCP 서버에 붙이는 이름 (도구는 클라이언트에 mcp__t3-code__delegate_task처럼 보인다). */
export const SERVER = "t3-code";
export const TIERS = CLIENT_TIERS.t3code;

/** T3 delegate_task의 role 값. */
const T3_ROLES = ["implementation", "research", "review", "design", "test", "general"] as const;
/** mshr 역할 이름(자유 형식) 중 흔한 것 → T3 role. 나머지는 생략한다 (T3 기본값). */
const ROLE_ALIASES: Readonly<Record<string, (typeof T3_ROLES)[number]>> = {
  dev: "implementation",
  developer: "implementation",
  impl: "implementation",
  reviewer: "review",
  qa: "test",
  tester: "test",
  researcher: "research",
  designer: "design",
};

export function t3Role(role: string | undefined): string | undefined {
  if (!role) return undefined;
  const r = role.toLowerCase();
  return (T3_ROLES as readonly string[]).includes(r) ? r : ROLE_ALIASES[r];
}

/**
 * 자식 셸에서 msh를 부르는 확실한 방법. 자식은 T3 서버가 띄운 프로세스라 리드의 PATH(플러그인 bin 등)를 물려받지 못할 수 있다.
 * 지금 도는 msh가 Node로 실행한 스크립트(dist/index.js 또는 plugin/lib/msh.mjs)를 그대로 가리킨다.
 */
export function mshInvocation(argv: readonly string[] = process.argv, execPath: string = process.execPath): string | undefined {
  const script = argv[1];
  return script ? `${shellQuote(execPath)} ${shellQuote(script)}` : undefined;
}

/** 배정 토큰 → T3 clientRequestId (배정마다 같고, 토큰은 드러나지 않는다). */
export function requestId(claim: string): string {
  return `mshr-${createHash("sha256").update(claim).digest("hex").slice(0, 32)}`;
}

export interface DispatchEnv {
  /** 리드 셸의 환경 (리드 프로바이더를 알아낼 때). */
  env?: NodeJS.ProcessEnv;
  /** msh를 부르는 대체 명령 (mshInvocation). */
  msh?: string;
}

/**
 * 노드 하나 → delegate_task 인자. target은 바꿀 것이 있을 때만 싣는다 (생략하면 T3가 리드의 프로바이더·모델을 물려준다).
 * 등급은 그 프로바이더의 추론 강도 옵션으로 옮긴다. 프로바이더를 모르면(리드를 알아내지 못했고 --subagent도 없음) 등급을 싣지 않는다.
 */
export function dispatch(task: ClientTask, ctx: DispatchContext, denv: DispatchEnv = {}): Record<string, unknown> {
  const lead = providerFromEnv(denv.env ?? process.env);
  const provider = ctx.subagent ?? lead;
  const c = modelChoice(task.model, TIERS);
  const target: Record<string, unknown> = {};
  if (ctx.subagent) target.providerInstanceId = ctx.subagent;
  // 다른 프로바이더로 넘기면 리드의 모델이 맞지 않는다: 이름을 직접 쓴 노드가 아니면 그 프로바이더의 기본 모델.
  const model = c.model ?? (ctx.subagent && ctx.subagent !== lead ? DEFAULT_MODELS[ctx.subagent] : undefined);
  if (model) target.model = model;
  const effortOption = provider ? EFFORT_OPTIONS[provider] : undefined;
  if (c.effort && effortOption) target.options = [{ id: effortOption, value: c.effort }];
  const role = t3Role(task.role);
  const msh = denv.msh ?? mshInvocation();
  const prompt = msh ? `${task.prompt}\n\nIf \`msh\` is not found in your shell, run it as: ${msh}\n` : task.prompt;
  return {
    tool: TOOL,
    server: SERVER,
    arguments: {
      task: prompt,
      title: `msh ${task.id}: ${task.title}`.slice(0, 512),
      ...(role ? { role } : {}),
      // 리드 몫 노드는 리드와 같은 폴더에서 돈다 (msh가 그렇게 배정했다). worktree는 msh 멤버(worktree 격리)의 몫이다.
      isolation: "shared",
      mode: "async",
      // 같은 배정을 두 번 넘겨도 자식은 하나 (T3가 clientRequestId로 거른다). 토큰 자체는 T3 기록에 남기지 않게 해시로.
      clientRequestId: requestId(task.claim),
      ...(Object.keys(target).length ? { target } : {}),
    },
  };
}

export const guide = `T3 Code: hand agent nodes to T3 Code delegated threads (the delegate_task tool of the t3-code MCP server, available to agents running inside T3 Code).
Each node runs in its own child thread, shown as a tab in the right panel where a person can follow it or step in.

1. msh run. If the mshr MCP server is loaded, call mshr_map once so the run map shows in this thread.
2. msh next --all --client t3code --json   (add --limit <n> to cap parallel children)
3. For every task in "tasks", call delegate_task with dispatch.arguments exactly as given. Make all the calls in one turn; they are independent and run in parallel.
4. Then:
   - If any child is still running, end your turn. T3 Code wakes this thread when a child finishes; then go back to step 2 (msh next --all), and run msh wait only when nothing is ready and no child is running.
   - If no child is running, run msh wait and go back to step 2 when it says "agent node ready".
   Each child calls msh done itself; downstream nodes become ready as soon as it does.
5. If a child finishes without calling msh done (msh status still shows the node claimed by the t3code subagent),
   record it yourself with that task's claim token (a node that has since been taken over is not touched):
   msh done <id> --claim <tasks[].claim> --summary "<its reply>"   or   msh fail <id> --claim <tasks[].claim> --reason "..."

Children inherit your provider and model. model: fast / deep set the provider's reasoning effort option (Claude: effort, Codex: reasoningEffort) to low / high; a model name is passed as target.model.
To run the children on another provider, add --subagent <provider instance id> (from orchestrator_capabilities, e.g. codex or claudeAgent).
Children never get more permission than this thread, and their shells do not have msh's environment: the prompt carries -C/-g and a fallback way to run msh.`;

const connector: ClientConnector = {
  name: "t3code",
  description: "agent nodes run as T3 Code delegated threads (delegate_task), visible as tabs beside this thread",
  envMarkers: [THREAD_ENV],
  dispatch: (task, ctx) => dispatch(task, ctx),
  // 설치할 파일이 없다: delegate_task는 T3 안의 모든 에이전트에게 이미 있다.
  setupFiles: () => ({}),
  guide,
  hint: (n) =>
    n > 1
      ? `Call delegate_task ${n} times now, in one turn, each with its dispatch.arguments as given, so they run in parallel. Then end your turn; T3 Code wakes you when a child finishes.`
      : "Call delegate_task with dispatch.arguments as given. Then end your turn; T3 Code wakes you when the child finishes.",
};

export default connector;
