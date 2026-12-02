import type { FinishStatus, TimedEvent } from "./events.js";
import type { GraphSpec, NodeStatus } from "./types.js";

export interface NodeState {
  status: NodeStatus;
  key?: string;
  outputHash?: string;
  exitCode?: number;
  summary?: string;
  costUsd?: number;
  /** 노드가 남긴 구조화된 결과 (JSON). */
  result?: unknown;
  /** 먼저 기록된 claim의 토큰. 동시에 claim하면 이 토큰을 가진 쪽이 이긴다. */
  claimToken?: string;
  /** claim한 세션 이름. */
  claimedBy?: string;
  claimedAt?: string;
  /** 준비된 시각 (마지막 ready 또는 release). 오래 아무도 안 가져간 노드를 알리는 데 쓴다. */
  readyAt?: string;
  /** msh rerun: 캐시를 무시하고 다시 실행. */
  force?: boolean;
  /** msh rerun --note: 다음 시도의 agent 노드 프롬프트에 붙일 피드백. */
  note?: string;
  /** 실행 중에 다시 평가가 요청됨. 끝나면 결과를 버리지 않고 캐시에만 남긴 뒤 pending으로 돌아간다. */
  stale?: boolean;
  /** 실행 중에 msh rerun(강제 또는 노트)이 들어옴. 워커는 헤드리스 agent 실행을 멈춘다. */
  restart?: boolean;
  startedAt?: string;
  finishedAt?: string;
  /** 이 그래프에서 실제로 실행된 횟수 (캐시 제외)와 누적 비용. */
  attempts?: number;
  totalCostUsd?: number;
}

export interface GraphState {
  graph: GraphSpec | null;
  nodes: Map<string, NodeState>;
}

const OK: ReadonlySet<NodeStatus> = new Set(["succeeded", "cached", "skipped"]);
const TERMINAL: ReadonlySet<NodeStatus> = new Set(["succeeded", "cached", "failed", "blocked", "skipped"]);

export const isOk = (s: NodeStatus): boolean => OK.has(s);
export const isTerminal = (s: NodeStatus): boolean => TERMINAL.has(s);

/** 한 이벤트가 바꾼 노드 상태. from이 없으면 새로 생김, to가 없으면 지워짐. 같은 상태로 다시 시작(start)한 것도 들어간다. */
export interface Transition {
  id: string;
  from?: NodeStatus;
  to?: NodeStatus;
}

/**
 * 상태 변화를 지켜보는 쪽 (msh map 타임라인). 이벤트마다 그 이벤트가 바꾼 노드와, 바뀐 뒤의 노드 상태를 받는다.
 * 노드 상태의 해석은 deriveState 한 곳에만 있고, 타임라인은 그 변화를 그대로 그린다.
 */
export type StateObserver = (e: TimedEvent, changes: Transition[], nodes: ReadonlyMap<string, NodeState>) => void;

/** 이벤트가 상태를 바꿀 수 있는 노드. undefined면 그래프 전체 (plan, reset, patch). */
function reach(e: TimedEvent): string[] | undefined {
  switch (e.type) {
    case "plan":
    case "reset":
    case "patch":
      return undefined;
    case "release":
    case "requeue":
      return e.ids;
    case "touched":
    case "budget":
      return [];
    default:
      return [e.id];
  }
}

/** 이벤트 로그를 재생해 현재 노드 상태를 만든다. 마지막 plan 이후만 본다. */
export function deriveState(events: TimedEvent[], observe?: StateObserver): GraphState {
  let graph: GraphSpec | null = null;
  let nodes = new Map<string, NodeState>();
  const tally = new Map<string, { attempts: number; cost: number }>();
  const fresh = (g: GraphSpec) => new Map(Object.keys(g.nodes).map((id) => [id, { status: "pending" as NodeStatus }]));
  /** 다시 평가할 노드. 실행 중이면 끝날 때까지 두고 stale 표시만 한다. */
  const requeue = (prev: NodeState | undefined, force: boolean, note?: string): NodeState => {
    const extra = { ...(force ? { force: true } : {}), ...(note ? { note } : {}) };
    if (prev?.status !== "running") return { status: "pending", ...extra };
    // 실행을 시작할 때의 force/note는 prev에 남아 있다. restart는 이번 요청이 rerun일 때만.
    return { ...prev, ...extra, stale: true, ...(force || note ? { restart: true } : {}) };
  };

  const apply = (e: TimedEvent): void => {
    if (e.type === "plan") {
      graph = e.graph;
      nodes = fresh(graph);
      tally.clear();
      return;
    }
    if (!graph) return;
    if (e.type === "reset") {
      // 이미 돌고 있는 명령 프로세스만 이어진다. 맡은 작업과 대기는 다시 평가된다.
      const prev = nodes;
      nodes = fresh(graph);
      for (const [id, ns] of prev) {
        if (!nodes.has(id)) continue;
        if (ns.status === "running") nodes.set(id, requeue(ns, false));
        // 아직 시작하지 않은 rerun(force, note)은 msh run의 재평가로 잃지 않는다.
        else if (ns.status === "pending" && (ns.force || ns.note)) nodes.set(id, requeue(undefined, ns.force === true, ns.note));
      }
      return;
    }
    if (e.type === "patch") {
      graph = e.graph;
      const next = new Map<string, NodeState>();
      const reset = new Set(e.reset);
      const force = new Set(e.force ?? []);
      for (const id of Object.keys(graph.nodes)) {
        const prev = nodes.get(id);
        const keep = prev?.status === "pending" && prev.force === true; // 앞선 rerun을 이어지는 편집이 지우지 않게
        next.set(id, prev && !reset.has(id) ? prev : requeue(prev, force.has(id) || keep, e.notes?.[id] ?? (keep ? prev?.note : undefined)));
      }
      nodes = next;
      return;
    }
    if (e.type === "touched" || e.type === "budget") return;
    if (e.type === "release") {
      for (const id of e.ids) {
        const ns = nodes.get(id);
        if (ns?.status === "claimed") nodes.set(id, { status: "ready", key: ns.key, note: ns.note, readyAt: e.ts });
      }
      return;
    }
    if (e.type === "requeue") {
      for (const id of e.ids) {
        if (!nodes.has(id)) continue;
        const note = e.notes?.[id];
        nodes.set(id, note ? { status: "pending", force: true, note } : { status: "pending", force: true });
      }
      return;
    }
    const ns = nodes.get(e.id);
    if (!ns) return;
    switch (e.type) {
      case "start":
        Object.assign(ns, { status: "running", key: e.key, startedAt: e.ts });
        break;
      case "ready":
        if (ns.status === "pending") Object.assign(ns, { status: "ready", key: e.key, readyAt: e.ts });
        break;
      case "claim":
        if (ns.status === "ready") Object.assign(ns, { status: "claimed", claimToken: e.token, claimedBy: e.by, claimedAt: e.ts });
        break;
      case "finish":
        // 지금 진행 중인 실행의 결과만 받는다 (지워졌다 다시 생긴 노드에 옛 결과가 붙지 않게).
        // 실패한 agent 노드를 사람이나 호스트가 성공으로 덮어쓰는 것(msh done)은 허용한다.
        const override = e.status === "succeeded" && ns.status === "failed" && graph.nodes[e.id]?.agent !== undefined;
        if (!override && (e.status === "cached" || e.status === "skipped" ? ns.status !== "pending" : !["running", "ready", "claimed"].includes(ns.status))) break;
        if (e.key && ns.key && e.key !== ns.key) break;
        if (e.status !== "cached" && e.status !== "skipped") {
          const t = tally.get(e.id) ?? { attempts: 0, cost: 0 };
          tally.set(e.id, { attempts: t.attempts + 1, cost: t.cost + (e.costUsd ?? 0) });
        }
        if (ns.stale) {
          // rerun이 들어왔으면 그 요청(force, note)으로 다시. 단순 재평가면 방금 결과가 캐시에 있으니 강제하지 않는다.
          nodes.set(e.id, ns.restart ? requeue(undefined, ns.force === true, ns.note) : requeue(undefined, false));
          break;
        }
        Object.assign(ns, {
          status: e.status satisfies FinishStatus,
          key: e.key ?? ns.key,
          outputHash: e.outputHash,
          exitCode: e.exitCode,
          summary: e.summary,
          costUsd: e.costUsd,
          result: e.result,
          finishedAt: e.ts,
        });
        break;
    }
  };

  for (const e of events) {
    if (!observe) {
      apply(e);
      continue;
    }
    // 이 이벤트가 바꿀 수 있는 노드만 비교한다 (큰 그래프에서 이벤트마다 전체를 훑지 않게). 그래프 전체가 바뀌는 것만 전부 본다.
    const ids = reach(e);
    const before = new Map((ids ?? [...nodes.keys()]).map((id) => [id, nodes.get(id)?.status]));
    const prev = nodes;
    apply(e);
    const changes: Transition[] = [];
    const restarted = e.type === "start" ? e.id : undefined; // 도는 중에 다시 시작: 상태는 같아도 새 실행이다
    for (const [id, from] of before) {
      const to = nodes.get(id)?.status;
      if (to !== from || id === restarted) changes.push({ id, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    }
    if (!ids) for (const [id, ns] of nodes) if (!prev.has(id)) changes.push({ id, to: ns.status });
    observe(e, changes, nodes);
  }

  for (const [id, t] of tally) {
    const ns = nodes.get(id);
    if (ns) Object.assign(ns, { attempts: t.attempts, ...(t.cost > 0 ? { totalCostUsd: Math.round(t.cost * 10000) / 10000 } : {}) });
  }
  if (graph) markBlocked(graph, nodes);
  return { graph, nodes };
}

function markBlocked(graph: GraphSpec, nodes: Map<string, NodeState>): void {
  const memo = new Map<string, boolean>();
  const failedUpstream = (id: string): boolean => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    memo.set(id, false);
    const result = (graph.nodes[id]?.needs ?? []).some((dep) => {
      const s = nodes.get(dep)?.status;
      if (s === "failed" && graph.nodes[dep]?.optional) return false;
      return s === "failed" || failedUpstream(dep);
    });
    memo.set(id, result);
    return result;
  };
  for (const [id, ns] of nodes) {
    if (ns.status === "pending" && failedUpstream(id)) ns.status = "blocked";
  }
}

/** 상위 노드가 모두 성공해서 지금 평가할 수 있는 pending 노드. */
export function launchable(state: GraphState): string[] {
  const { graph, nodes } = state;
  if (!graph) return [];
  return Object.keys(graph.nodes).filter((id) => {
    if (nodes.get(id)?.status !== "pending") return false;
    return (graph.nodes[id]!.needs ?? []).every((dep) => {
      const s = nodes.get(dep)?.status ?? "pending";
      return isOk(s) || (s === "failed" && graph.nodes[dep]?.optional === true);
    });
  });
}

/** 직접 의존 노드의 상태, 요약, 결과. 프롬프트와 $MSHR_UPSTREAM에 쓴다. */
export interface Upstream {
  id: string;
  status: string;
  summary: string;
  result?: unknown;
  /** run 노드의 전체 출력 파일 (요약에 다 안 담긴 줄을 읽을 수 있게). */
  log?: string;
}

/** 노드가 기다리는 노드들의 상태·요약·결과. logOf를 주면 run 노드의 출력 파일 경로도 붙인다. */
export function upstreamOf(state: GraphState, id: string, logOf?: (dep: string) => string | undefined): Upstream[] {
  return (state.graph?.nodes[id]?.needs ?? []).map((dep) => {
    const ns = state.nodes.get(dep);
    const log = logOf && state.graph?.nodes[dep]?.run !== undefined ? logOf(dep) : undefined;
    return {
      id: dep,
      status: ns?.status ?? "pending",
      summary: ns?.summary ?? "",
      ...(ns?.result !== undefined ? { result: ns.result } : {}),
      ...(log ? { log } : {}),
    };
  });
}

export function depOutputs(state: GraphState, id: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dep of state.graph?.nodes[id]?.needs ?? []) {
    out[dep] = state.nodes.get(dep)?.outputHash ?? "";
  }
  return out;
}

/** 마지막 plan 이후 msh run이 한 번이라도 있었는지. 수정 연산 뒤 워커를 자동으로 띄울지 정한다. */
export function hasStarted(events: { type: string }[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const t = events[i]!.type;
    if (t === "reset") return true;
    if (t === "plan") return false;
  }
  return false;
}
