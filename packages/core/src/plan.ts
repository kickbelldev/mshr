import { createHash } from "node:crypto";
import type { TimedEvent } from "./events.js";

export function validPlanId(value: string): boolean {
  return /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|legacy-[a-f0-9]{64})$/.test(value);
}

type PlanEvent = Extract<TimedEvent, { type: "plan" }>;

// UUID 도입 전 로그는 원본을 바꾸지 않고 계획 내용과 기록 시각으로 식별한다.
const planIdOf = (event: PlanEvent) => event.planId ?? "legacy-" + createHash("sha256").update(JSON.stringify(event)).digest("hex");

/** UUID는 소유권 확인에, index는 현재 계획의 기록 범위를 찾는 데만 쓴다. */
export function currentPlan(events: TimedEvent[]) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.type === "plan") return { id: planIdOf(event), index, event };
  }
  return undefined;
}

/** 기록에 남은 계획 전부, 오래된 것부터. end: 그 계획의 기록이 끝나는 곳 (다음 계획의 위치). */
export function allPlans(events: TimedEvent[]): { id: string; end: number }[] {
  const starts = events.flatMap((event, index) => (event.type === "plan" ? [{ id: planIdOf(event), index }] : []));
  return starts.map(({ id }, i) => ({ id, end: starts[i + 1]?.index ?? events.length }));
}

export function eventsSincePlan(events: TimedEvent[]): TimedEvent[] {
  return events.slice(currentPlan(events)?.index ?? 0);
}

export function assertPlan(actual: string | undefined, expected: string | undefined): void {
  if (!expected || !validPlanId(expected)) throw new Error("a valid plan ID is required. Nothing was recorded");
  if (actual !== expected) throw new Error("the plan was replaced. Nothing was recorded");
}
