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
