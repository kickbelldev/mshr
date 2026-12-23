import { createHash } from "node:crypto";
import { clientGuide, shellQuote, subagentTitle, type ClientConnector, type ClientTask, type DispatchContext } from "@mshr/core";
import { THREAD_ENV, providerForClient, providerFromEnv, selectModel, type T3Selection } from "./provider.js";

export { CLIENT_PROVIDERS, providerForClient, DEFAULT_MODELS, EFFORT_OPTIONS, PROVIDER_IDS, THREAD_ENV, TIERS, providerFromEnv, selectModel, type SelectOptions, type T3Selection } from "./provider.js";
export { WORKFLOW_FILE, WORKFLOW_NAME, startCommand, workflowSource, workflowsDir } from "./workflow.js";

/**
 * T3 Code 커넥터: T3 Code 스레드 안에서 일하는 리드가 agent 노드를 T3 Code의 위임 스레드(delegate_task)로 넘긴다.
 * T3 Code는 스레드·프로바이더·자식 스레드를 스스로 관리하는 메타 하네스라서, mshr는 그래프(무엇을 언제)만 정하고
 * 실제로 띄우고 보여 주고 승인을 받는 일은 T3의 오케스트레이션에 맡긴다.
 *
 * - 자식 스레드는 T3 화면 오른쪽 패널에 탭으로 보이고, 사람이 그 스레드에서 끼어들 수 있다. 끝나면 T3가 부모(리드) 스레드를 깨운다.
 * - 자식은 끝날 때 직접 msh done/fail을 부른다 (프롬프트 끝의 명령, -C/-g 박힘). 그래프 상태는 늘 mshr 한 곳에 있다.
 * - 노드마다 다른 프로바이더를 쓸 수 있다: --provider <provider 인스턴스 id> (예: Claude 리드가 codex에 맡김).
 * - 자식 권한은 부모 스레드를 넘을 수 없다 (T3 규칙). 자식 셸에는 msh 환경 변수가 없다.
 *
 * delegate_task 입력 모양: t3 contracts orchestratorMcp.ts OrchestratorMcpDelegateTaskInput
 * (task, title, role, target{providerInstanceId, model, options}, isolation shared|worktree, mode async|wait, clientRequestId).
 */

export const TOOL = "delegate_task";
/** T3 Code가 자기 MCP 서버에 붙이는 이름 (도구는 클라이언트에 mcp__t3-code__delegate_task처럼 보인다). */
export const SERVER = "t3-code";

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

/** delegate_task의 target 모양 (T3 contracts OrchestratorMcpTarget). */
export function delegateTarget(sel: T3Selection): Record<string, unknown> {
  return {
    ...(sel.instanceId ? { providerInstanceId: sel.instanceId } : {}),
    ...(sel.model ? { model: sel.model } : {}),
    ...(sel.options ? { options: sel.options } : {}),
  };
}

/**
 * 노드 하나 → delegate_task 인자. 모델 선택은 selectModel 한 번으로 정하고, 그 결과를 두 모양으로 싣는다:
 * - arguments.target: 바꿀 것만 (생략하면 T3가 리드의 프로바이더·모델을 물려준다).
 * - selection: provider와 모델을 다 채운 선택 (리드가 없는 실험 워크플로가 agent 단계에 그대로 쓴다). 채울 수 없으면 null.
 */
export function dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown> {
  const env = ctx.env ?? process.env;
  const lead = providerForClient(ctx.leadClient) ?? (ctx.leadClient === undefined ? providerFromEnv(env) : undefined);
  const pick = { provider: ctx.provider, lead, env };
  const selected = selectModel(task.model, pick);
  const target = delegateTarget(selected);
  if ((task.model === "fast" || task.model === "deep") && !selected.options) {
    ctx.onNotice?.(`The ${task.model} effort option could not be applied without a known T3 provider.`);
  }
  let selection: T3Selection | null | undefined;
  if (ctx.includeSelection === true) {
    try {
      selection = selectModel(task.model, { ...pick, complete: true });
    } catch {
      selection = null;
    }
  }
  const role = t3Role(task.role);
  const msh = ctx.msh ?? mshInvocation();
  const prompt = msh ? `${task.prompt}\n\nIf \`msh\` is not found in your shell, run it as: ${msh}\n` : task.prompt;
  return {
    tool: TOOL,
    server: SERVER,
    arguments: {
      task: prompt,
      title: subagentTitle(task).slice(0, 512),
      ...(role ? { role } : {}),
      // 리드 몫 노드는 리드와 같은 폴더에서 돈다 (msh가 그렇게 배정했다). worktree는 msh 멤버(worktree 격리)의 몫이다.
      isolation: "shared",
      mode: "async",
      // 같은 배정을 두 번 넘겨도 자식은 하나 (T3가 clientRequestId로 거른다). 토큰 자체는 T3 기록에 남기지 않게 해시로.
      clientRequestId: requestId(task.claim),
      ...(Object.keys(target).length ? { target } : {}),
    },
    ...(selection !== undefined ? { selection } : {}),
  };
}

/**
 * 넘긴 뒤 기다리는 법. 공통 안내(슬롯이 빌 때까지 들고 있기)와 다르다: T3는 자식이 끝날 때 리드를 깨우지만,
 * 거절된 위임에는 깨울 자식이 없고 msh wait는 그 배정을 진행 중으로 본다. 그래서 거절된 노드는 바로 돌려놓는다.
 */
export const waitHint =
  "If delegate_task refuses a task, run that task's releaseCommand right away (no child will wake you for it, and msh wait would keep counting it as running); it is claimed again next time. If a child is still running, end your turn: T3 Code wakes this thread when one finishes, then claim again with msh next --all. Run msh wait only when no child is running. If a child ended with a question, its node is back in the graph: answer it with the msh answer command shown by msh next --all, then claim again.";

export const guide = clientGuide(
  "t3code",
  `T3 Code: hand agent nodes to T3 Code delegated threads (the delegate_task tool of the t3-code MCP server, available to agents running inside T3 Code).
Each node runs in its own child thread, shown as a tab in the right panel where a person can follow it or step in.
If the mshr MCP server is loaded, call mshr_map once so the run map shows in this thread.`,
  `For every task in "tasks", call delegate_task with dispatch.arguments exactly as given. Make all the calls in one turn; they are independent and run in parallel.`,
  `Children inherit your provider and model. model: fast / deep set the provider's reasoning effort option (Claude: effort, Codex: reasoningEffort) to low / high; a model name is passed as target.model.
To run the children on another provider, add --provider <id> (from orchestrator_capabilities, e.g. codex or claudeAgent); a provider without a known default model also needs MSHR_T3_MODEL.
The workflow driver adds --workflow to next --all to request a complete dispatch.selection.
Children never get more permission than this thread, and their shells do not have msh's environment: the prompt carries -C/-g and a fallback way to run msh.`,
  waitHint,
);

const connector: ClientConnector = {
  name: "t3code",
  description: "agent nodes run as T3 Code delegated threads (delegate_task), visible as tabs beside this thread",
  envMarkers: [THREAD_ENV],
  dispatch,
  // 설치할 파일이 없다: delegate_task는 T3 안의 모든 에이전트에게 이미 있다.
  setupFiles: () => ({}),
  guide,
  hint: (n) =>
    n > 1 ? `Call delegate_task ${n} times now, in one turn, each with its dispatch.arguments as given, so they run in parallel.` : "Call delegate_task with dispatch.arguments as given.",
  waitHint,
  leadSleeps: true,
};

export default connector;
