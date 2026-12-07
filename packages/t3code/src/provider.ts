import { modelChoice, type ModelChoice } from "@mshr/core";

/**
 * T3 Code(https://github.com/pingdotgg/t3code)의 프로바이더·모델 선택. 이 파일 하나가 정한다:
 * 커넥터(delegate_task의 target), 실험 워크플로(agent 단계의 model), 터미널 어댑터(@mshr/term-t3code, `t3 thread start`)가
 * 모두 selectModel의 결과를 그대로 쓴다. 각 호출 경로가 결과를 다시 해석하지 않는다.
 *
 * - provider 인스턴스 id는 기본 설치에서 드라이버 종류와 같다 (t3 contracts providerInstance.ts): Claude = "claudeAgent", Codex = "codex".
 *   사용자가 만든 인스턴스는 다른 id를 쓸 수 있다. 그런 인스턴스는 기본 모델을 모르므로 모델을 함께 줘야 한다.
 * - 기본 모델은 contracts model.ts의 DEFAULT_MODEL_BY_PROVIDER.
 * - 추론 강도 옵션 id는 프로바이더마다 다르다: Claude는 "effort" (ClaudeModelCatalog), Codex는 "reasoningEffort" (CodexProvider).
 * - 모델 등급은 T3 전용 표(TIERS)로 옮긴다. T3는 여러 프로바이더를 돌리니 등급은 그 프로바이더의 추론 강도로만 옮기고
 *   모델 이름은 짐작하지 않는다. Core의 CLIENT_TIERS(러너 이름으로도 찾는 표)에는 넣지 않는다.
 * - 환경 변수: MSHR_T3_PROVIDER (provider 인스턴스 id), MSHR_T3_MODEL (모델 slug). 명시한 값이 먼저다.
 */

/** 에이전트 종류(명령 이름) → T3 provider 인스턴스 id. */
export const PROVIDER_IDS: Readonly<Record<string, string>> = { claude: "claudeAgent", codex: "codex" };

/** Connector name → default T3 provider instance. */
export const CLIENT_PROVIDERS: Readonly<Record<string, string>> = { "claude-code": "claudeAgent", codex: "codex" };

export function providerForClient(client?: string): string | undefined {
  return client && Object.hasOwn(CLIENT_PROVIDERS, client) ? CLIENT_PROVIDERS[client] : undefined;
}

/** provider 인스턴스 id → 기본 모델 slug. */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = { claudeAgent: "claude-opus-5-5", codex: "gpt-6-astra" };

/** provider 인스턴스 id → 추론 강도 옵션 id. 없는 프로바이더에는 등급을 옮기지 않는다. */
export const EFFORT_OPTIONS: Readonly<Record<string, string>> = { claudeAgent: "effort", codex: "reasoningEffort" };

/** T3 커넥터의 모델 등급: 프로바이더의 추론 강도. */
export const TIERS = { fast: { effort: "low" }, deep: { effort: "high" } } as const satisfies Partial<Record<"fast" | "deep", ModelChoice>>;

/** T3 Code가 자기 스레드의 에이전트 셸에 넣는 변수 (t3 server preview/PortScanner.ts AGENT_THREAD_ENV). */
export const THREAD_ENV = "T3CODE_THREAD_ID";

/**
 * 이 셸을 띄운 에이전트의 프로바이더 (T3 안에서도 에이전트는 자기 표시를 남긴다). 모르면 undefined.
 * Claude Code는 CLAUDECODE, Codex는 CODEX_THREAD_ID 또는 CODEX_SANDBOX.
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDECODE) return PROVIDER_IDS.claude;
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return PROVIDER_IDS.codex;
  return undefined;
}

/** T3의 모델 선택 (delegate_task target, 워크플로 agent의 model, thread start 인자가 모두 이 모양에서 나온다). */
export interface T3Selection {
  instanceId?: string;
  model?: string;
  options?: { id: string; value: string }[];
}

export interface SelectOptions {
  /** 고른 provider 인스턴스 id (--provider). 없으면 MSHR_T3_PROVIDER. */
  provider?: string;
  /** 리드(지금 셸)의 provider. 고른 것이 없으면 자식이 이것을 물려받는다. */
  lead?: string;
  /** 터미널 명령의 --model 리터럴. MSHR_T3_MODEL 다음 우선순위. */
  fallbackModel?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * true면 instanceId와 model을 늘 채운다 (워크플로 agent, thread start는 둘 다 필요하다). 채울 수 없으면 던진다.
   * false(커넥터)면 바꿀 것만 싣는다: 생략한 값은 T3가 리드의 것을 물려준다.
   */
  complete?: boolean;
}

const set = (v: string | undefined) => (v?.trim() ? v.trim() : undefined);

/** 노드의 model(등급 또는 모델 이름) → T3 모델 선택. */
export function selectModel(nodeModel: string | undefined, opts: SelectOptions = {}): T3Selection {
  const env = opts.env ?? process.env;
  const chosen = set(opts.provider) ?? set(env.MSHR_T3_PROVIDER);
  const provider = chosen ?? opts.lead;
  const c = modelChoice(nodeModel, TIERS);
  // 다른 프로바이더로 넘기거나(리드의 모델이 맞지 않는다) 전부 채워야 하면 기본 모델까지 정한다.
  const needModel = opts.complete === true || (chosen !== undefined && chosen !== opts.lead);
  const model = c.model ?? set(env.MSHR_T3_MODEL) ?? opts.fallbackModel ?? (needModel && provider && Object.hasOwn(DEFAULT_MODELS, provider) ? DEFAULT_MODELS[provider] : undefined);
  const instanceId = opts.complete ? provider : chosen;
  const effortOption = provider && Object.hasOwn(EFFORT_OPTIONS, provider) ? EFFORT_OPTIONS[provider] : undefined;
  const sel: T3Selection = {
    ...(instanceId ? { instanceId } : {}),
    ...(model ? { model } : {}),
    ...(c.effort && effortOption ? { options: [{ id: effortOption, value: c.effort }] } : {}),
  };
  if (opts.complete) {
    if (!sel.instanceId) throw new Error("no T3 provider: pass a provider instance id or set MSHR_T3_PROVIDER");
    if (!sel.model) throw new Error(`no default model for T3 provider "${sel.instanceId}": pass a model or set MSHR_T3_MODEL`);
  }
  return sel;
}
