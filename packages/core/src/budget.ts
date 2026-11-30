import type { TimedEvent } from "./events.js";
import type { Budget, GraphSpec } from "./types.js";

/**
 * 헤드리스 agent 실행에 쓴 돈과 횟수 (마지막 plan 이후).
 * 호스트와 대화형 멤버가 처리한 노드는 msh가 띄운 것이 아니라 세지 않는다.
 */
export interface BudgetUse {
  usd: number;
  runs: number;
}

export function budgetUse(events: TimedEvent[]): BudgetUse {
  let start = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.type === "plan") {
      start = i;
      break;
    }
  }
  let graph: GraphSpec | null = null;
  let usd = 0;
  let runs = 0;
  for (const e of events.slice(start)) {
    if (e.type === "plan" || e.type === "patch") graph = e.graph;
    // msh가 띄운 agent 실행만 start가 있다 (호스트·멤버 노드는 ready → claim).
    else if (e.type === "start" && e.key !== "" && graph?.nodes[e.id]?.agent !== undefined) runs++;
    else if (e.type === "finish" && e.costUsd) usd += e.costUsd;
  }
  return { usd: Math.round(usd * 10000) / 10000, runs };
}

/** 넘은 한도를 설명한다. 넘지 않았으면 null. */
export function overBudget(budget: Budget | undefined, use: BudgetUse): string | null {
  if (!budget) return null;
  if (budget.usd !== undefined && use.usd >= budget.usd) return `agent cost $${use.usd.toFixed(2)} reached the budget of $${budget.usd}`;
  if (budget.agentRuns !== undefined && use.runs >= budget.agentRuns) return `${use.runs} agent runs reached the budget of ${budget.agentRuns}`;
  return null;
}

export function describeBudget(budget: Budget | undefined, use: BudgetUse): string {
  const parts = [
    `$${use.usd.toFixed(2)}${budget?.usd !== undefined ? ` of $${budget.usd}` : ""}`,
    `${use.runs}${budget?.agentRuns !== undefined ? ` of ${budget.agentRuns}` : ""} agent runs`,
  ];
  return `${parts.join(", ")}${budget ? "" : " (no budget set)"}`;
}
