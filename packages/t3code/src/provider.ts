/**
 * T3 Code(https://github.com/pingdotgg/t3code)의 프로바이더 표. 커넥터(delegate_task로 자식 스레드)와
 * 터미널 어댑터(@mshr/term-t3code, `t3 thread start`)가 같은 표를 쓴다: 둘 다 "어느 프로바이더 인스턴스에 어떤 모델·옵션으로"를 정해야 한다.
 *
 * - provider 인스턴스 id는 기본 설치에서 드라이버 종류와 같다 (t3 contracts providerInstance.ts): Claude = "claudeAgent", Codex = "codex".
 * - 기본 모델은 contracts model.ts의 DEFAULT_MODEL_BY_PROVIDER.
 * - 추론 강도 옵션 id는 프로바이더마다 다르다: Claude는 "effort" (ClaudeModelCatalog), Codex는 "reasoningEffort" (CodexProvider).
 */

/** 에이전트 종류(명령 이름) → T3 provider 인스턴스 id. */
export const PROVIDER_IDS: Readonly<Record<string, string>> = { claude: "claudeAgent", codex: "codex" };

/** provider 인스턴스 id → 기본 모델 slug. */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = { claudeAgent: "claude-opus-5-5", codex: "gpt-6-astra" };

/** provider 인스턴스 id → 추론 강도 옵션 id. 없는 프로바이더에는 등급을 옮기지 않는다. */
export const EFFORT_OPTIONS: Readonly<Record<string, string>> = { claudeAgent: "effort", codex: "reasoningEffort" };

/** T3 Code가 자기 스레드의 에이전트 셸에 넣는 변수 (t3 server preview/PortScanner.ts AGENT_THREAD_ENV). */
export const THREAD_ENV = "T3CODE_THREAD_ID";

/** 지금 셸이 T3 Code 스레드 안인가. */
export function insideT3(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[THREAD_ENV]?.trim());
}

/**
 * 이 셸을 띄운 에이전트의 프로바이더 (T3 안에서도 에이전트는 자기 표시를 남긴다). 모르면 undefined.
 * Claude Code는 CLAUDECODE=1, Codex는 CODEX_THREAD_ID 또는 CODEX_SANDBOX.
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDECODE === "1") return PROVIDER_IDS.claude;
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return PROVIDER_IDS.codex;
  return undefined;
}
