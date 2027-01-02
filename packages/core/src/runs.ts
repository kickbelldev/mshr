import type { TimedEvent } from "./events.js";
import { layersOf } from "./layers.js";
import { type MapData, mapSnapshot } from "./map.js";
import type { NodePhase } from "./phase.js";
import { allPlans } from "./plan.js";
import type { RunState } from "./run-state.js";

/** 작업 목록의 한 줄. 그래프의 기록에서 계획 하나를 실행 하나로 본다. */
export interface RunSummary {
  planId: string;
  /** 이름 있는 그래프. ""는 기본 그래프. */
  graph: string;
  /** 사용자가 요청한 일 (GraphSpec.title). */
  title?: string;
  source?: string;
  startedAt: string;
  /** 마지막 기록 시각. */
  updatedAt: string;
  state: RunState;
  /** 도는 작업이 모두 에이전트가 맡아 간 것(claimed)이다. 그 에이전트가 쉬고 있으면 아무도 이어 하지 않는다. */
  handsOnly?: true;
  /** 상태를 설명하는 글: 사용자에게 물은 말, 도는 작업, 실패한 작업과 이유, 마지막 결과. */
  detail?: string;
  /** 끝난 작업 수와 전체 작업 수 (지운 작업은 뺀다). */
  done: number;
  total: number;
  /** 단계마다 그 안의 작업이 어떤 상태인지 (지운 작업은 뺀다). 목록에서 어디까지 갔는지 보이는 작은 지도다. */
  stages: NodePhase[][];
  /** 다음 계획으로 바뀐 지난 실행. 지도는 planId로 연다 (pastMap). */
  past?: true;
}

/** end까지의 기록을 그 계획이 살아 있던 때의 모습으로. 지난 계획은 마지막 기록에서 시계를 멈춘다. */
function mapUntil(events: TimedEvent[], end: number, graph: string | undefined): MapData {
  if (end === events.length) return mapSnapshot(events, graph)!.map;
  return mapSnapshot(events.slice(0, end), graph, Date.parse(events[end - 1]!.ts), true)!.map;
}

/**
 * 한 그래프의 실행들, 오래된 것부터. 아무 작업도 하지 않고 바뀐 계획(고쳐 다시 올린 계획)은 뺀다.
 * known: 지난번에 구한 실행. 지난 계획의 기록은 바뀌지 않으므로 다시 재생하지 않는다.
 */
export function runsOf(events: TimedEvent[], graph?: string, known: readonly RunSummary[] = []): RunSummary[] {
  const plans = allPlans(events);
  const before = new Map(known.filter((r) => r.past).map((r) => [r.planId, r]));
  return plans.flatMap(({ id, end }, i): RunSummary[] => {
    const past = i < plans.length - 1;
    const same = past ? before.get(id) : undefined;
    if (same) return [same];
    const map = mapUntil(events, end, graph);
    if (past && !map.nodes.some((n) => n.segments.some((s) => s.kind === "run" || s.kind === "work"))) return [];
    const nodes = map.nodes.filter((n) => n.phase !== "removed");
    // 사용자에게 묻고 멈춘 작업은 도는 중이 아니라 사용자를 기다린다.
    const asking = new Set((map.messages ?? []).flatMap((m) => (m.waitingOn?.kind === "user" && m.waits ? [m.waits] : [])));
    const handsOnly = nodes.some((n) => n.status === "claimed") && !nodes.some((n) => n.status === "running");
    return [{
      planId: id,
      graph: graph ?? "",
      ...(map.title ? { title: map.title } : {}),
      ...(map.source ? { source: map.source } : {}),
      startedAt: map.startedAt,
      updatedAt: events[end - 1]!.ts,
      state: map.state!,
      ...(handsOnly ? { handsOnly } : {}),
      ...(map.detail ? { detail: map.detail } : {}),
      done: nodes.filter((n) => n.phase === "done").length,
      total: nodes.length,
      stages: layersOf(nodes).map((layer) => layer.map((n) => (asking.has(n.id) ? "user" : n.phase))),
      ...(past ? { past: true as const } : {}),
    }];
  });
}

/**
 * 지난 실행의 지도. 지금 계획이거나 없는 계획이면 undefined.
 * 더 바뀌지 않으므로, 끝나지 않은 작업은 도는 중이나 답을 기다리는 중으로 보이지 않게 대기로 되돌린다.
 */
export function pastMap(events: TimedEvent[], graph: string | undefined, planId: string): MapData | undefined {
  const plan = allPlans(events).slice(0, -1).find((p) => p.id === planId);
  if (!plan) return undefined;
  const map = mapUntil(events, plan.end, graph);
  const ended: NodePhase[] = ["done", "failed", "blocked", "removed"];
  return {
    ...map,
    past: true,
    pace: "stop",
    nodes: map.nodes.map(({ ask: _ask, ...n }) => ({
      ...n,
      phase: ended.includes(n.phase) ? n.phase : "pending",
      segments: n.segments.map((s) => (s.end === undefined ? { ...s, end: map.duration, status: "stopped" as const } : s)),
    })),
    ...(map.messages ? { messages: map.messages.map(({ waitingOn, waits: _waits, ...m }) => (waitingOn ? { ...m, closed: true as const } : m)) } : {}),
  };
}
