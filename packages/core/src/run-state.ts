import { headlineOf } from "./headline.js";
import type { MapData, MapNode } from "./map.js";
import type { NodePhase } from "./phase.js";
import type { GraphState } from "./state.js";
import { limitSummary } from "./summary-limit.js";
import { runOutcome } from "./wait.js";

/**
 * 실행 하나가 어떻게 됐는지: 상태와 그것을 설명하는 글 한 줄. 지도가 이 값을 싣고, 작업 목록(runs.ts)과 화면은 그대로 쓴다.
 * 화면이 노드를 세어 다시 판단하지 않는다.
 *
 * user: 사용자의 답이나 승인을 기다린다. working: 돌고 있다. waiting: 에이전트나 멤버가 맡기를 기다린다.
 * failed: 꼭 필요한 작업이 실패했다. done: 다 끝났다. stopped: 다 끝나기 전에 멈췄거나 다음 계획으로 바뀌었다.
 */
export type RunState = "user" | "working" | "waiting" | "failed" | "done" | "stopped";

const DETAIL_MAX = 400;
const nameOf = (n: MapNode) => n.title ?? n.id;
const names = (nodes: MapNode[]) => nodes.map(nameOf).join(", ") || undefined;
const headline = (n: MapNode) => headlineOf(n.kind, n.summary);
const endOf = (n: MapNode) => n.segments.at(-1)?.end ?? 0;

type Judged = Pick<MapData, "nodes" | "messages" | "pace">;
const question = (map: Judged) => map.messages?.find((m) => m.waitingOn?.kind === "user");

function stateOf(map: Judged, state: GraphState, past: boolean): RunState {
  const outcome = runOutcome(state);
  if (past) return outcome === "incomplete" ? "stopped" : outcome;
  if (question(map) || map.nodes.some((n) => n.phase === "user")) return "user";
  if (map.pace === "fast" && !state.stopped) return "working";
  if (outcome !== "incomplete") return outcome;
  return state.stopped ? "stopped" : "waiting";
}

/** 마지막 결과: 뒤에 쓰는 작업이 없는 끝난 작업 가운데 가장 늦게 끝난 것. 에이전트의 글이 명령의 출력보다 먼저다. */
function resultOf(nodes: MapNode[]): string | undefined {
  const used = new Set(nodes.flatMap((n) => n.needs));
  const last = nodes
    .filter((n) => n.phase === "done" && n.kind !== "approval" && !used.has(n.id) && headline(n))
    .sort((a, b) => Number(b.kind === "agent") - Number(a.kind === "agent") || endOf(b) - endOf(a))[0];
  return last && headline(last);
}

function detailOf(map: Judged, state: RunState): string | undefined {
  const nodes = map.nodes.filter((n) => n.phase !== "removed");
  const at = (...phases: NodePhase[]) => nodes.filter((n) => phases.includes(n.phase));
  switch (state) {
    case "user":
      return question(map)?.text ?? at("user")[0]?.text;
    case "working":
      return names(at("working")) ?? names(at("queued"));
    case "waiting":
      return names(at("lead", "member"));
    case "failed": {
      const failed = at("failed").find((n) => !n.optional);
      return failed && [nameOf(failed), headline(failed)].filter(Boolean).join(": ");
    }
    case "done":
      return resultOf(nodes);
    case "stopped":
      return undefined;
  }
}

/** past: 다음 계획으로 바뀐 실행. */
export function judgeRun(map: Judged, graph: GraphState, past: boolean): { state: RunState; detail?: string } {
  const state = stateOf(map, graph, past);
  const detail = detailOf(map, state);
  return { state, ...(detail ? { detail: limitSummary(detail, DETAIL_MAX) } : {}) };
}
