import { createHash } from "node:crypto";
import type { TimedEvent } from "./events.js";

export function validPlanId(value: string): boolean {
  return /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|legacy-[a-f0-9]{64})$/.test(value);
}

/** UUID는 소유권 확인에, index는 현재 계획의 기록 범위를 찾는 데만 쓴다. */
export function currentPlan(events: TimedEvent[]) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.type !== "plan") continue;
    // UUID 도입 전 로그는 원본을 바꾸지 않고 계획 내용과 기록 시각으로 식별한다.
    const id = event.planId ?? "legacy-" + createHash("sha256").update(JSON.stringify(event)).digest("hex");
    return { id, index, event };
  }
  return undefined;
}

export function eventsSincePlan(events: TimedEvent[]): TimedEvent[] {
  return events.slice(currentPlan(events)?.index ?? 0);
}

export function assertPlan(actual: string | undefined, expected: string | undefined): void {
  if (!expected || !validPlanId(expected)) throw new Error("a valid plan ID is required. Nothing was recorded");
  if (actual !== expected) throw new Error("the plan was replaced. Nothing was recorded");
}
