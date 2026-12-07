/** 모델 등급. 커넥터와 내장 러너가 실제 모델(또는 추론 강도)로 바꾼다. */
export const MODEL_TIERS = ["fast", "default", "deep"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/**
 * 클라이언트별 모델 등급표 (한곳에서 관리). 커넥터와 내장 러너가 같이 쓴다.
 * claude: Claude Code 서브에이전트의 model과 claude -p --model. codex: 추론 강도 (서브에이전트 정의와 codex exec -c).
 */
export const CLIENT_TIERS = {
  claude: { fast: { model: "haiku" }, deep: { model: "opus" } },
  codex: { fast: { effort: "low" }, deep: { effort: "high" } },
  // T3 Code는 여러 프로바이더를 돌린다: 등급은 프로바이더마다 있는 추론 강도 옵션으로만 옮긴다 (모델 이름은 프로바이더마다 달라 짐작하지 않는다).
  t3code: { fast: { effort: "low" }, deep: { effort: "high" } },
} as const satisfies Record<string, Partial<Record<"fast" | "deep", ModelChoice>>>;

export interface ModelChoice {
  /** 실제 모델 이름. 없으면 클라이언트 기본값. */
  model?: string;
  /** 추론 강도 (low, medium, high). 없으면 기본값. */
  effort?: string;
  /** 등급으로 지정했을 때 그 등급. 모델 이름을 직접 쓴 노드는 없다. */
  tier?: ModelTier;
}

/** 노드의 model을 해석한다. 등급이면 tiers 표대로, 그 밖의 문자열은 모델 이름 그대로. */
export function modelChoice(model: string | undefined, tiers: Partial<Record<"fast" | "deep", ModelChoice>>): ModelChoice {
  if (!model || model === "default") return { tier: "default" };
  if (model === "fast" || model === "deep") return { tier: model, ...(tiers[model] ?? {}) };
  return { model };
}

/**
 * 내장 러너(claude, codex)에 노드의 model을 넘기는 환경 변수. 러너 명령이 쓴다 (PRESET_RUNNERS).
 * MSHR_MODEL_TIER: 등급 (모델 이름을 직접 쓴 노드는 없음), MSHR_MODEL: 모델 이름, MSHR_REASONING_EFFORT: 추론 강도.
 * 등급표가 없는 러너(사용자 정의)는 등급만 받고, 이름을 직접 쓴 노드면 이름도 받는다.
 * 해당 없는 변수는 빈 값으로 둔다: 워커가 물려받은 값이 노드에 새지 않게 (러너 명령은 빈 값을 없는 것으로 본다).
 */
export function runnerModelEnv(runner: string, model: string | undefined): Record<string, string> {
  const none = { MSHR_MODEL_TIER: "", MSHR_MODEL: "", MSHR_REASONING_EFFORT: "" };
  if (model === undefined) return none;
  const tiers: Partial<Record<"fast" | "deep", ModelChoice>> = Object.hasOwn(CLIENT_TIERS, runner) ? CLIENT_TIERS[runner as keyof typeof CLIENT_TIERS] : {};
  const c = modelChoice(model, tiers);
  return {
    ...none,
    ...(c.tier ? { MSHR_MODEL_TIER: c.tier } : {}),
    ...(c.model ? { MSHR_MODEL: c.model } : {}),
    ...(c.effort ? { MSHR_REASONING_EFFORT: c.effort } : {}),
  };
}
