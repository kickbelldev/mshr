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
  /** claim한 쪽의 종류. member: 팀 멤버 세션, client: 리드 클라이언트의 서브에이전트, 없음: 리드 자신. */
  claimOwner?: "member" | "client";
  /** 이 시각이 지나도록 끝나지 않으면 claim을 풀어 다시 ready로 (releaseExpired). */
  claimUntil?: string;
  /**
   * 이 노드가 마지막으로 ready가 된 이벤트의 번호 (로그 안 위치). 다시 평가·rerun·교체·해제로 ready가 될 때마다 바뀐다.
   * 배정(claim 토큰과 함께)을 구별하는 데 쓴다: 같은 토큰·키여도 회차가 다르면 다른 배정이다.
   */
  epoch?: number;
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

/** 이벤트 로그를 재생해 현재 노드 상태를 만든다. 마지막 plan 이후만 본다. */
export function deriveState(events: TimedEvent[]): GraphState {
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

  for (let seq = 0; seq < events.length; seq++) {
    const e = events[seq]!;
    if (e.type === "plan") {
      graph = e.graph;
      nodes = fresh(graph);
      tally.clear();
      continue;
    }
    if (!graph) continue;
    if (e.type === "reset") {
      const prev = nodes;
      nodes = fresh(graph);
      for (const [id, ns] of prev) {
        if (!nodes.has(id)) continue;
        if (ns.status === "running") nodes.set(id, requeue(ns, false));
        // 아직 시작하지 않은 rerun(force, note)은 msh run의 재평가로 잃지 않는다.
        else if (ns.status === "pending" && (ns.force || ns.note)) nodes.set(id, requeue(undefined, ns.force === true, ns.note));
      }
      continue;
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
      continue;
    }
    if (e.type === "touched" || e.type === "budget") continue;
    if (e.type === "release") {
      for (const id of e.ids) {
        const ns = nodes.get(id);
        if (e.tokens?.[id] !== undefined && ns?.claimToken !== e.tokens[id]) continue;
        if (ns?.status === "claimed") nodes.set(id, { status: "ready", key: ns.key, note: ns.note, readyAt: e.ts, epoch: seq });
      }
      continue;
    }
    if (e.type === "requeue") {
      for (const id of e.ids) {
        if (!nodes.has(id)) continue;
        const note = e.notes?.[id];
        nodes.set(id, note ? { status: "pending", force: true, note } : { status: "pending", force: true });
      }
      continue;
    }
    const ns = nodes.get(e.id);
    if (!ns) continue;
    switch (e.type) {
      case "start":
        Object.assign(ns, { status: "running", key: e.key, startedAt: e.ts });
        break;
      case "ready":
        if (ns.status === "pending") Object.assign(ns, { status: "ready", key: e.key, readyAt: e.ts, epoch: seq });
        break;
      case "claim":
        if (ns.status === "ready") Object.assign(ns, { status: "claimed", claimToken: e.token, claimedBy: e.by, claimedAt: e.ts, claimUntil: e.until, claimOwner: e.owner });
        break;
      case "finish":
        // 지금 진행 중인 실행의 결과만 받는다 (지워졌다 다시 생긴 노드에 옛 결과가 붙지 않게).
        // 실패한 agent 노드를 사람이나 호스트가 성공으로 덮어쓰는 것(msh done)은 허용한다.
        const override = e.status === "succeeded" && ns.status === "failed" && graph.nodes[e.id]?.agent !== undefined;
        if (!override && (e.status === "cached" || e.status === "skipped" ? ns.status !== "pending" : !["running", "ready", "claimed"].includes(ns.status))) break;
        if (e.key && ns.key && e.key !== ns.key) break;
        if (e.claim !== undefined && (ns.status !== "claimed" || ns.claimToken !== e.claim)) break;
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
