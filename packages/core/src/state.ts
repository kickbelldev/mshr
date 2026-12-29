import { limitSummary } from "./summary-limit.js";
import { isDeepStrictEqual } from "node:util";
import { ancestors } from "./graph.js";
import { sha256 } from "./hash.js";
import { awaitsAnswer, MessageLog, type Message } from "./message-log.js";
import { currentPlan } from "./plan.js";
import type { FinishStatus, ReplyVia, TimedEvent } from "./events.js";
import type { GraphSpec, NodeStatus } from "./types.js";
import type { ApplyPlan } from "./worktree.js";
import { WorkerLog, type ClientWorker } from "./worker-log.js";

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
  /** 도는 헤드리스 agent 실행의 token (start). 이것으로 말하고 듣기만 하고, 끝내는 것은 워커다. */
  runToken?: string;
  /** 도는 실행이 답을 기다리려고 작업을 돌려놓았다. 실행이 끝나면 결과를 받지 않고 pending으로 돌아간다. */
  handedBack?: true;
  /** claim한 멤버 이름과 그 세션 id (리드면 없음). 배정 회수와 확인은 세션 id로 한다. */
  claimedBy?: string;
  claimSession?: string;
  /** 리드가 클라이언트 서브에이전트에게 넘긴 배정이면 그 클라이언트 이름 (서브에이전트가 직접 msh done을 부른다). */
  claimClient?: string;
  /** 서브에이전트가 스스로 가져간 배정이면, 리드가 그 서브에이전트를 띄울 때 넘긴 작업. */
  claimStartedAs?: string;
  claimedAt?: string;
  /** 이 배정의 작업 공간(멤버 worktree 경로)과 맞춘 커밋 (claim 때 확정). 반영의 시작점. null: 작업 공간 없음, undefined: 예전 형식의 배정. */
  claimWorkspace?: string | null;
  claimBase?: string;
  /** 반영 예정인 커밋 (stage). checkpoint와 다르면 반영이 확인되지 않은 것. */
  staged?: string;
  /** staged를 반영할 계획 (다시 설치해도 같은 결과). */
  stagedPlan?: ApplyPlan;
  /** 본 트리에 반영이 확인된 마지막 커밋 (applied). 다음 반영은 여기서부터. */
  checkpoint?: string;
  /** 준비된 시각 (마지막 ready 또는 release). 오래 아무도 안 가져간 노드를 알리는 데 쓴다. */
  readyAt?: string;
  /** msh rerun: 캐시를 무시하고 다시 실행. */
  force?: boolean;
  /** msh rerun --note: 다음 시도의 agent 노드 프롬프트에 붙일 피드백. */
  note?: string;
  /**
   * 도는 중이거나 맡긴 중에 다시 평가가 요청됨. 끝나면 결과를 버리지 않고 캐시에만 남긴 뒤 pending으로 돌아간다.
   * 맡긴 노드(claimed)는 상위 노드의 결과가 그대로인 것이 확인되면 지워진다 (claimDeps).
   */
  stale?: boolean;
  /** 다시 평가하기 전, 이 배정이 받은 상위 노드의 출력 (depOutputs). 다시 평가한 결과가 이것과 다르면 배정을 거둔다. */
  claimDeps?: Record<string, string>;
  /** 실행 중에 msh rerun(강제 또는 노트)이 들어옴. 워커는 헤드리스 agent 실행을 멈춘다. */
  restart?: boolean;
  /** msh stop <id>로 끝낸 실행. 실패지만 그때까지의 로그가 남아 있다. */
  stopped?: boolean;
  startedAt?: string;
  finishedAt?: string;
  /** 승인 노드: 사용자가 그 화면에서 직접 답했다. */
  answeredVia?: ReplyVia;
  /** 이 그래프에서 실제로 실행된 횟수 (캐시 제외)와 누적 비용. */
  attempts?: number;
  totalCostUsd?: number;
}

/**
 * 결과를 남기지 못한 채 배정이 끝난 클라이언트 서브에이전트. msh는 서브에이전트를 멈출 수 없어서 아직 파일을 고치고 있을 수 있다.
 * 같은 노드를 다시 맡기는 쪽이 먼저 멈추도록 알린다.
 */
export interface StrayWorker {
  client: string;
  /** 다른 작업을 하러 띄운 서브에이전트면 그 작업 (클라이언트 화면에는 그 이름으로 있다). */
  startedAs?: string;
  claimedAt: string;
}

/** 승인 노드의 물음. key: 물을 때의 근거. answer: 승인받은 답 (거절은 남기지 않는다: 다시 평가하면 새로 묻는다). */
export interface Ask {
  id: string;
  key: string;
  answer?: { outputHash: string; summary: string };
}

export interface GraphState {
  planId?: string;
  graph: GraphSpec | null;
  nodes: Map<string, NodeState>;
  /** 승인 노드마다 아직 유효한 물음 (approval.ts). 다시 평가해도 위쪽이 다시 실행되지 않았으면 남는다. */
  asks: ReadonlyMap<string, Ask>;
  /** 그래프 판: 노드를 다시 대기시키는 기록(plan, patch, reset, requeue)마다 1씩 오른다. 워커 이벤트는 자기가 읽은 판일 때만 반영된다. */
  rev: number;
  /** 이 판에서 적용에 실패한 모양 변경 (열쇠 → 이유, reshape-failed). 워커는 이것을 다시 시도하지 않는다. */
  failedReshapes: ReadonlyMap<string, string>;
  /** msh stop으로 멈춘 상태: 다음 msh run(reset)이나 새 계획까지 워커가 아무것도 시작하지 않는다. */
  stopped: boolean;
  /** 현재 failedReshapes 항목이 events 로그에서 처음 받아들여진 인덱스 (requeue 뒤에도 wait가 새 실패를 놓치지 않게). */
  failedReshapeIndex: ReadonlyMap<string, number>;
  /** 노드 id → 배정이 거둬졌지만 아직 일하고 있을 수 있는 서브에이전트. 다음 claim이 가져가면 지워진다. */
  strayWorkers: ReadonlyMap<string, StrayWorker>;
  /** 첫 배정의 token → 일하고 있거나 다음 작업을 찾는 클라이언트 서브에이전트 (worker-log.ts). */
  workers: ReadonlyMap<string, ClientWorker>;
  /** 이 계획에서 에이전트끼리 주고받은 말 (message-log.ts). */
  messages: readonly Message[];
  /** 지금까지 쓴 말의 번호 (계획을 바꿔도 이어진다). */
  messageCount: number;
  /** 배정(헤드리스면 실행) token → claim(start) 이벤트 위치. */
  claimedAt: ReadonlyMap<string, number>;
}

/** 지금 이 작업을 하는 쪽의 token: 배정이거나, 도는 헤드리스 실행. 작업을 돌려놓은 실행은 더 이상 아니다. */
export function activeToken(ns: NodeState | undefined): string | undefined {
  if (ns?.status === "claimed") return ns.claimToken;
  return ns?.status === "running" && !ns.handedBack ? ns.runToken : undefined;
}

/** 배정을 쥔 쪽의 이름 (사람에게 보일 것). 멤버 이름, 클라이언트 서브에이전트, 리드 본인이면 없음. */
export function holderOf(ns: NodeState): string | undefined {
  if (ns.status !== "claimed") return undefined;
  return ns.claimedBy ?? (ns.claimClient ? `${ns.claimClient} subagent` : undefined);
}

/**
 * 조회용 노드 상태: 배정의 token과 반영 계획, 내부 비교값은 뺀다. token은 그 배정을 쥔 쪽만 받는다 (msh next, msh work, msh task --as).
 * 상태를 밖으로 내보내는 출력(JSON 포함)은 이것을 쓴다.
 */
export function publicNodeState(ns: NodeState): Omit<NodeState, "claimToken" | "runToken" | "stagedPlan" | "claimDeps"> {
  const { claimToken: _token, runToken: _run, stagedPlan: _plan, claimDeps: _deps, ...rest } = ns;
  return rest;
}

const OK: ReadonlySet<NodeStatus> = new Set(["succeeded", "cached", "skipped"]);
const TERMINAL: ReadonlySet<NodeStatus> = new Set(["succeeded", "cached", "failed", "blocked", "skipped"]);

export const isOk = (s: NodeStatus): boolean => OK.has(s);
export const isTerminal = (s: NodeStatus): boolean => TERMINAL.has(s);

/**
 * 아래 노드가 dep를 다 기다린 것으로 보나: 성공·캐시·건너뜀, 또는 optional 노드의 실패.
 * 실행 판단(launchable)과 설명(msh why)이 같은 규칙을 쓴다.
 */
export function isDepSatisfied(graph: GraphSpec, nodes: ReadonlyMap<string, NodeState>, dep: string): boolean {
  const s = nodes.get(dep)?.status ?? "pending";
  return isOk(s) || (s === "failed" && graph.nodes[dep]?.optional === true);
}

/** key로 시작한 실행이 지금도 그 노드의 실행인가. 아니면(멈춤, 삭제, 다시 대기) 결과를 받지 않고 프로세스도 끝낸다. */
export function isCurrentRun(state: Pick<GraphState, "nodes">, id: string, key: string): boolean {
  const ns = state.nodes.get(id);
  return ns?.status === "running" && ns.key === key;
}

/** 아래를 막는 실패: optional이 아닌 노드의 실패. 막힘 표시(markBlocked)와 대기 종료(wait)가 같은 규칙을 쓴다. */
export function isRequiredFailure(graph: GraphSpec | null, nodes: ReadonlyMap<string, NodeState>, id: string): boolean {
  return nodes.get(id)?.status === "failed" && graph?.nodes[id]?.optional !== true;
}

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

/** 이벤트가 상태를 바꿀 수 있는 노드. undefined면 그래프 전체 (plan, reset, patch, 전체 stop). */
function reach(e: TimedEvent): string[] | undefined {
  switch (e.type) {
    case "plan":
    case "reset":
    case "patch":
      return undefined;
    case "claim":
      return [e.id, ...(e.reset ?? [])];
    case "release":
    case "requeue":
      return e.ids;
    case "stop":
      return e.ids;
    case "touched":
    case "budget":
    case "reshape-failed":
    case "message":
    case "answer":
    case "defer":
    case "hand-back":
    case "seen":
    case "leave":
      return [];
    default:
      return [e.id];
  }
}

/** 이벤트 로그를 재생해 현재 노드 상태를 만든다. 마지막 plan 이후만 본다. */
export function deriveState(events: TimedEvent[], observe?: StateObserver, observeFrom = 0): GraphState {
  let graph: GraphSpec | null = null;
  let nodes = new Map<string, NodeState>();
  let rev = 0;
  let stopped = false;
  const failedReshapes = new Map<string, string>();
  const failedReshapeIndex = new Map<string, number>();
  const asks = new Map<string, Ask>();
  /** 승인 노드 앞의 노드들. 그래프가 바뀌면 다시 계산한다. */
  const before = new WeakMap<GraphSpec, Map<string, Set<string>>>();
  const askedAfter = (g: GraphSpec, id: string): Set<string> => {
    let known = before.get(g);
    if (!known) before.set(g, (known = new Map()));
    let set = known.get(id);
    if (!set) known.set(id, (set = ancestors(g, id)));
    return set;
  };
  const tally = new Map<string, { attempts: number; cost: number }>();
  const fresh = (g: GraphSpec) => new Map(Object.keys(g.nodes).map((id) => [id, { status: "pending" as NodeStatus }]));
  /** 다시 평가할 노드. 실행 중이면 끝날 때까지 두고 stale 표시만 한다. */
  const requeue = (prev: NodeState | undefined, force: boolean, note?: string): NodeState => {
    const extra = { ...(force ? { force: true } : {}), ...(note ? { note } : {}) };
    if (prev?.status !== "running") return { status: "pending", ...extra };
    // 실행을 시작할 때의 force/note는 prev에 남아 있다. restart는 이번 요청이 rerun일 때만.
    // 다시 돌리려고 곧 멈출 실행이므로 말하고 듣는 자격과, 돌려놓은 것도 끝난다.
    if (force || note) return { ...prev, ...extra, stale: true, restart: true, runToken: undefined, handedBack: undefined };
    return { ...prev, ...extra, stale: true };
  };

  // 재실행을 끝내기 전에는 재평가·재배정으로 이전 성공 캐시가 되살아나면 안 된다.
  const unfinishedRerun = (ns?: NodeState) => !!ns?.force &&
    (ns.status === "pending" || ns.status === "ready" || ns.status === "claimed");

  const countAttempt = (id: string, costUsd = 0) => {
    const t = tally.get(id) ?? { attempts: 0, cost: 0 };
    tally.set(id, { attempts: t.attempts + 1, cost: t.cost + costUsd });
  };

  /** 다시 평가하는 동안 상위 노드의 결과를 확인하지 못한 배정. 상위 노드가 끝나면 다른 노드의 이벤트로도 상태가 바뀐다. */
  const unconfirmed = new Set<string>();
  /**
   * msh run의 재평가는 배정을 풀지 않는다: 맡은 쪽은 아직 일하는 중이라, 풀면 같은 작업이 두 번 나간다.
   * 상위 노드가 모두 다시 끝났을 때 결과가 그대로면 배정을 확정하고, 달라졌으면 그때 거둔다.
   */
  const confirmClaims = (g: GraphSpec) => {
    for (const id of unconfirmed) {
      const ns = nodes.get(id);
      if (ns?.status !== "claimed" || !ns.claimDeps) {
        unconfirmed.delete(id);
        continue;
      }
      if (!(g.nodes[id]?.needs ?? []).every((dep) => isDepSatisfied(g, nodes, dep))) continue;
      unconfirmed.delete(id);
      if (isDeepStrictEqual(depOutputs({ graph: g, nodes }, id), ns.claimDeps)) {
        delete ns.stale;
        delete ns.claimDeps;
      } else {
        const keep = unfinishedRerun(ns);
        nodes.set(id, requeue(ns, keep, keep ? ns.note : undefined));
      }
    }
  };

  // 상태가 같아도 새 시도를 시작한 경우 그 노드를 관찰자에게 알린다.
  const apply = (e: TimedEvent, index: number): string | undefined => {
    if (e.type === "plan") {
      graph = e.graph;
      rev++;
      stopped = false;
      failedReshapes.clear();
      failedReshapeIndex.clear();
      nodes = fresh(graph);
      asks.clear();
      tally.clear();
      return;
    }
    if (!graph) return;
    if (e.type === "stop") {
      if (e.ids) {
        for (const id of e.ids) {
          const ns = nodes.get(id);
          if (ns?.status !== "running") continue;
          countAttempt(id);
          nodes.set(id, {
            status: "failed", stopped: true, key: ns.key, note: ns.note, startedAt: ns.startedAt, finishedAt: e.ts,
            summary: e.reason ?? "stopped with msh stop",
          });
        }
        return;
      }
      rev++;
      stopped = true;
      for (const [id, ns] of nodes) {
        if (ns.status !== "running") continue;
        countAttempt(id);
        nodes.set(id, { status: "pending", force: true, ...(ns.note ? { note: ns.note } : {}) });
      }
      return;
    }
    if (e.type === "reset") {
      rev++;
      stopped = false;
      failedReshapes.clear();
      failedReshapeIndex.clear();
      const prev = nodes;
      nodes = fresh(graph);
      for (const [id, ns] of prev) {
        if (!nodes.has(id)) continue;
        if (ns.status === "running") nodes.set(id, requeue(ns, false));
        else if (ns.status === "claimed") {
          // 이미 확인을 기다리던 배정이면 처음 받은 값을 그대로 둔다 (지금 상위 노드는 다시 평가하는 중이다).
          nodes.set(id, { ...ns, stale: true, claimDeps: ns.claimDeps ?? depOutputs({ graph, nodes: prev }, id) });
          unconfirmed.add(id);
        }
        // 아직 시작하지 않은 rerun(force, note)은 msh run의 재평가로 잃지 않는다.
        else if (unfinishedRerun(ns)) nodes.set(id, requeue(undefined, true, ns.note));
      }
      return;
    }
    if (e.type === "patch") {
      graph = e.graph;
      rev++;
      failedReshapes.clear();
      failedReshapeIndex.clear();
      const next = new Map<string, NodeState>();
      const reset = new Set(e.reset);
      const force = new Set(e.force ?? []);
      for (const id of Object.keys(graph.nodes)) {
        const prev = nodes.get(id);
        const keep = unfinishedRerun(prev);
        next.set(id, prev && !reset.has(id) ? prev : requeue(prev, force.has(id) || keep, e.notes?.[id] ?? (keep ? prev?.note : undefined)));
      }
      nodes = next;
      for (const id of asks.keys()) if (force.has(id) || graph.nodes[id]?.approve === undefined) asks.delete(id);
      return;
    }
    if (e.type === "touched" || e.type === "budget") return;
    // 말은 노드 상태를 바꾸지 않는다 (MessageLog가 따로 재생한다).
    if (e.type === "message" || e.type === "answer" || e.type === "defer" || e.type === "hand-back" || e.type === "seen" || e.type === "leave") return;
    if (e.type === "reshape-failed") {
      if (e.rev === rev && !failedReshapes.has(e.key)) {
        failedReshapes.set(e.key, e.reason);
        failedReshapeIndex.set(e.key, index);
      }
      return;
    }
    if (e.type === "release") {
      for (const id of e.ids) {
        const ns = nodes.get(id);
        if (ns?.runToken !== undefined && activeToken(ns) === e.tokens?.[id]) ns.handedBack = true;
        if (ns?.status !== "claimed") continue;
        // 토큰을 남긴 해제는 그 배정일 때만 (그 사이 다시 넘어간 배정을 늦게 풀지 않게).
        if (e.tokens && e.tokens[id] !== ns.claimToken) continue;
        // 상위 노드를 다시 평가하는 중이면 ns.key가 아직 맞는지 모른다: ready로 내놓지 않고 처음부터 다시 평가한다.
        if (ns.claimDeps) nodes.set(id, requeue(ns, unfinishedRerun(ns), ns.note));
        else nodes.set(id, { status: "ready", key: ns.key, ...(ns.force ? { force: true } : {}), note: ns.note, readyAt: e.ts });
      }
      return;
    }
    if (e.type === "requeue") {
      rev++;
      for (const id of e.ids) {
        const previous = nodes.get(id);
        if (!previous) continue;
        asks.delete(id);
        // 워커가 중단된 실행을 복구할 때도 그 시도에 붙은 피드백을 넘긴다.
        const note = e.notes?.[id] ?? (previous.status === "running" ? previous.note : undefined);
        nodes.set(id, note ? { status: "pending", force: true, note } : { status: "pending", force: true });
      }
      return;
    }
    const ns = nodes.get(e.id);
    if (!ns) return;
    // 워커가 옛 그래프 판으로 계산한 이벤트는 버린다.
    if ((e.type === "start" || e.type === "ready" || e.type === "finish") && e.rev !== undefined && e.rev !== rev) return;
    /** 이 배정의 기록인가 (토큰이 지금 claim과 같다). */
    const holds = (token: string) => ns.status === "claimed" && ns.claimToken === token;
    switch (e.type) {
      case "stage":
        if (holds(e.token)) Object.assign(ns, { staged: e.to, stagedPlan: e.plan });
        break;
      case "applied":
        if (holds(e.token) && ns.staged === e.to) ns.checkpoint = e.to;
        break;
      case "start":
        Object.assign(ns, { status: "running", key: e.key, startedAt: e.ts, ...(e.token ? { runToken: e.token } : {}) });
        return e.id;
      case "ready":
        if (ns.status !== "pending") break;
        Object.assign(ns, { status: "ready", key: e.key, readyAt: e.ts });
        if (e.ask !== undefined) asks.set(e.id, { id: e.ask, key: e.key });
        break;
      case "claim": {
        // 리드의 takeover는 실패했거나 누가 쥐고 있던 노드도 가져온다 (이전 배정은 끝난다).
        const from = e.takeover ? ["ready", "failed", "claimed"] : ["ready"];
        if (!from.includes(ns.status)) break;
        if (e.takeover && e.reset?.length) {
          rev++;
          for (const id of e.reset) {
            const prev = nodes.get(id);
            if (!prev) continue;
            const keep = unfinishedRerun(prev);
            nodes.set(id, requeue(prev, keep, keep ? prev.note : undefined));
          }
        }
        nodes.set(e.id, {
          status: "claimed",
          ...(unfinishedRerun(ns) ? { force: true } : {}),
          ...(ns.claimDeps ? { stale: true, claimDeps: ns.claimDeps } : {}),
          key: ns.key,
          note: ns.note,
          readyAt: ns.readyAt,
          claimToken: e.token,
          claimedAt: e.ts,
          ...(e.by ? { claimedBy: e.by } : {}),
          ...(e.session ? { claimSession: e.session } : {}),
          ...(e.client ? { claimClient: e.client } : {}),
          ...(e.worker ? { claimStartedAs: e.worker.startedAs } : {}),
          ...(e.workspace !== undefined ? { claimWorkspace: e.workspace } : {}),
          ...(e.workspace && e.base ? { claimBase: e.base, checkpoint: e.base } : {}),
        });
        return e.id;
      }
      case "finish": {
        // 배정의 결과는 그 배정이 지금도 유효할 때만 받는다.
        if (e.claim !== undefined) {
          if (!holds(e.claim)) break;
        } else if (e.ask !== undefined) {
          // 사용자의 답은 지금 열려 있는 그 물음에만 받는다.
          if (ns.status !== "ready" || asks.get(e.id)?.id !== e.ask) break;
        } else {
          // 토큰 없는 결과는 워커의 것뿐이다: 실행 중인 노드의 결과, 또는 아직 대기 중인 노드의 캐시·건너뛰기.
          // 배정(claimed)된 노드는 토큰 없이 끝낼 수 없다 (토큰이 없다는 것을 다른 뜻으로 읽지 않는다).
          if (e.status === "cached" || e.status === "skipped" ? ns.status !== "pending" : ns.status !== "running") break;
        }
        if (e.key && ns.key && e.key !== ns.key) break;
        if (e.status !== "cached" && e.status !== "skipped") {
          countAttempt(e.id, e.costUsd);
          // 다시 실행됐다: 출력이 같아도 아래쪽 승인은 새로 받는다.
          for (const id of asks.keys()) if (askedAfter(graph, id).has(e.id)) asks.delete(id);
          const ask = asks.get(e.id);
          if (ask && e.status === "succeeded") ask.answer = { outputHash: e.outputHash!, summary: e.summary };
          else asks.delete(e.id);
        }
        if (ns.handedBack) {
          nodes.set(e.id, requeue(undefined, true, [ns.note, e.summary].filter(Boolean).join("\n\n")));
          break;
        }
        if (ns.stale) {
          // 성공한 시도만 캐시에 기록된다. 실패하거나 폐기한 재실행은 이전 성공을 되살리지 않는다.
          const retryFresh = ns.restart === true || (ns.force === true && e.status !== "succeeded");
          nodes.set(e.id, requeue(undefined, retryFresh, retryFresh ? ns.note : undefined));
          break;
        }
        delete ns.force;
        delete ns.runToken;
        Object.assign(ns, {
          status: e.status satisfies FinishStatus,
          key: e.key ?? ns.key,
          outputHash: e.outputHash,
          exitCode: e.exitCode,
          summary: limitSummary(e.summary ?? ""),
          costUsd: e.costUsd,
          result: e.result,
          finishedAt: e.ts,
          answeredVia: e.via,
        });
        break;
      }
    }
  };

  const strayWorkers = new Map<string, StrayWorker>();
  /** 지금 유효한 배정. earlier: 이 배정이 넘겨받은 이전 서브에이전트 (배정을 되돌려 놓으면 다시 알린다). */
  const assigned = new Map<string, { token: string; worker?: StrayWorker; earlier?: StrayWorker }>();
  /**
   * 배정이 어떤 이유로 끝났든(rerun, patch, 상위 결과 변경, takeover, 새 계획) 여기서 한 번에 본다.
   * 맡은 쪽이 결과를 냈거나, msh release로 일부러 되돌린 배정만 빼고 이전 서브에이전트가 남아 있다고 본다.
   */
  const trackAssignments = (e: TimedEvent) => {
    for (const [id, a] of assigned) {
      const ns = nodes.get(id);
      if (ns?.status === "claimed" && ns.claimToken === a.token) continue;
      assigned.delete(id);
      if (e.type === "finish" && e.claim === a.token) continue;
      const left = e.type === "release" ? a.earlier : a.worker;
      if (left) strayWorkers.set(id, left);
    }
    if (e.type !== "claim") return;
    const ns = nodes.get(e.id);
    if (ns?.status !== "claimed" || ns.claimToken !== e.token) return;
    const earlier = strayWorkers.get(e.id);
    assigned.set(e.id, {
      token: e.token,
      ...(e.client ? { worker: { client: e.client, claimedAt: e.ts, ...(e.worker ? { startedAs: e.worker.startedAs } : {}) } } : {}),
      ...(earlier ? { earlier } : {}),
    });
    // takeover는 작업 설명을 받지 않으므로 알림을 본 것이 아니다.
    if (!e.takeover) strayWorkers.delete(e.id);
  };

  const log = new MessageLog();
  const workerLog = new WorkerLog();
  const step = (e: TimedEvent, index: number): string | undefined => {
    const restarted = apply(e, index);
    if (graph && unconfirmed.size > 0) confirmClaims(graph);
    trackAssignments(e);
    log.observe(e, index, nodes);
    workerLog.observe(e, graph, nodes);
    return restarted;
  };

  // 관찰 구간 이전의 기록도 재생한다. 계획을 교체해도 rev는 로그 전체에서 증가한다.
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (!observe || i < observeFrom) {
      step(e, i);
      continue;
    }
    // 이 이벤트가 바꿀 수 있는 노드만 비교한다 (큰 그래프에서 이벤트마다 전체를 훑지 않게). 그래프 전체가 바뀌는 것만 전부 본다.
    const own = reach(e);
    const ids = own && [...new Set([...own, ...unconfirmed])];
    const before = new Map((ids ?? [...nodes.keys()]).map((id) => [id, nodes.get(id)?.status]));
    const prev = nodes;
    const restarted = step(e, i);
    const changes: Transition[] = [];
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
  return { graph, nodes, asks, rev, stopped, failedReshapes, failedReshapeIndex, strayWorkers, workers: workerLog.workers, messages: log.messages, messageCount: log.count, claimedAt: log.claimedAt, planId: currentPlan(events)?.id };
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
      return isRequiredFailure(graph, nodes, dep) || failedUpstream(dep);
    });
    memo.set(id, result);
    return result;
  };
  for (const [id, ns] of nodes) {
    if (ns.status === "pending" && failedUpstream(id)) ns.status = "blocked";
  }
}

/** 상위 노드가 모두 성공해서 지금 평가할 수 있는 pending 노드. 답을 기다리며 돌려놓은 것은 뺀다. */
export function launchable(state: GraphState): string[] {
  const { graph, nodes } = state;
  if (!graph) return [];
  return Object.keys(graph.nodes).filter((id) => {
    if (nodes.get(id)?.status !== "pending" || awaitsAnswer(state, id)) return false;
    return (graph.nodes[id]!.needs ?? []).every((dep) => isDepSatisfied(graph, nodes, dep));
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

/** 지난 계획에서 같은 id가 남긴 파일은 현재 실행의 출력이 아니다. */
export function hasCurrentLog(ns: NodeState): boolean {
  return ns.status === "running" || ns.status === "cached" || ns.status === "succeeded" || (ns.status === "failed" && (ns.outputHash !== undefined || ns.stopped === true));
}

/** 노드가 기다리는 노드들의 상태·요약·결과. logOf를 주면 run 노드의 출력 파일 경로도 붙인다. */
export function upstreamOf(state: GraphState, id: string, logOf?: (dep: string) => string | undefined): Upstream[] {
  const needs = state.graph?.nodes[id]?.needs ?? [];
  // 에이전트에 직접 건네는 요약은 합쳐서 16,384 UTF-16 코드 단위로 제한한다. 구조화 결과와 실행 파일은 유지한다.
  const budget = logOf ? Math.floor(16_384 / Math.max(1, needs.length)) : undefined;
  return needs.map((dep) => {
    const ns = state.nodes.get(dep);
    const log = logOf && ns && hasCurrentLog(ns) && state.graph?.nodes[dep]?.run !== undefined ? logOf(dep) : undefined;
    return {
      id: dep,
      status: ns?.status ?? "pending",
      summary: limitSummary(ns?.summary ?? "", budget),
      ...(ns?.result !== undefined ? { result: ns.result } : {}),
      ...(log ? { log } : {}),
    };
  });
}

export function depOutputs(state: Pick<GraphState, "graph" | "nodes">, id: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dep of state.graph?.nodes[id]?.needs ?? []) {
    const ns = state.nodes.get(dep);
    // 대화형 실패와 건너뜀은 출력 파일이 없어도 하위에 서로 다른 상태와 요약을 전달한다.
    if (ns?.status === "failed" || ns?.status === "skipped") {
      const exitOnly = state.graph?.nodes[dep]?.fingerprint === "exit" && ns.outputHash !== undefined;
      out[dep] = sha256(JSON.stringify([ns.status, ns.outputHash, exitOnly ? null : ns.summary]));
    } else {
      out[dep] = ns?.outputHash ?? "";
    }
  }
  return out;
}

/** 마지막 plan 이후 msh run이 있었고 그 뒤로 멈추지 않았는지. 수정 연산 뒤 워커를 자동으로 띄울지 정한다. */
export function hasStarted(events: { type: string; ids?: string[] }[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, ids } = events[i]!;
    if (type === "reset") return true;
    if (type === "plan" || (type === "stop" && !ids)) return false;
  }
  return false;
}
