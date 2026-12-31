/** 비용 상한: 고를 수 있는 금액과 적는 법. 단위는 모두 달러다. */

/** 요청 창과, 닿은 뒤에 올릴 때 고르는 금액. */
export const LIMITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/** 요청 창에서 처음 고를 때 보이는 것. 큰 일은 닿은 뒤에 올릴 수 있다. */
export const FIRST_LIMITS = LIMITS.filter((limit) => limit <= 50);

export const dollars = (usd: number): string => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;

/** 센트 아래만 남았으면 닿은 것이다. */
export const isReached = (limit: number | undefined, spent: number): boolean => limit !== undefined && limit - spent < 0.01;

/** 닿은 상한을 올릴 때 고를 것. */
export const raisesOf = (limit: number, spent: number): number[] => LIMITS.filter((more) => more > limit && !isReached(more, spent)).slice(0, 3);
