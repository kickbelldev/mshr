import { limitSummary } from "./summary-limit.js";
import { pendingApprovals } from "./approval.js";
import { currentPlan } from "./plan.js";
import { budgetUse } from "./budget.js";
import { type FinishStatus, type TimedEvent } from "./events.js";
import { deriveState, type Transition } from "./state.js";
import { holderOf, isTerminal, type NodeState } from "./node-state.js";
import { phaseOf, type NodePhase } from "./phase.js";
import { judgeRun, type RunState } from "./run-state.js";
import { hasPendingReshape } from "./reshape.js";
import { ownerLabel, resolveNodeRunner, type Route, routeOf } from "./runners.js";
import { nodeKind } from "./graph.js";
import type { ApprovalOption } from "./options.js";
import { messagesOf, type MapMessage } from "./messages.js";
import type { GraphSpec, NodeKind, NodeSpec, NodeStatus } from "./types.js";

export { phaseOf, type NodePhase } from "./phase.js";

/**
 * msh map에 쓸 실행 기록: 마지막 plan 이후 이벤트를 노드별 시간 구간으로 묶는다.
 * 시간은 plan 시각부터의 초.
 */
export interface MapSegment {
  /** run: msh가 실행 (명령 또는 헤드리스 agent). wait: agent 노드가 맡을 쪽을 기다림. work: 호스트나 멤버가 맡아서 일함. cache, skip: 순간. */
  kind: "run" | "wait" | "work" | "cache" | "skip";
  start: number;
  /** 아직 안 끝났으면 없음. */
  end?: number;
  /** 이 구간이 어떻게 됐나. 화면은 이 값만 쓴다 (core가 정한다: 상태 변화에서 따라 나온다). */
  status: SegmentStatus;
  by?: string;
  /** 이 작업을 받은 클라이언트 커넥터의 이름 (claim에 기록된 값: claude-code, codex 등). */
  client?: string;
  summary?: string;
  costUsd?: number;
}

/**
 * running: 도는 중·맡아서 일하는 중. waiting: 맡을 쪽을 기다림. stopped: 결과 없이 끝남 (재실행·다시 평가·삭제·msh stop으로 중단).
 * 나머지는 받아들여진 finish의 결과.
 */
export type SegmentStatus = "running" | "waiting" | "stopped" | FinishStatus;

export interface MapNode {
  id: string;
  /** 사람이 읽는 이름 (NodeSpec.title). */
  title?: string;
  kind: NodeKind;
  text: string;
  needs: string[];
  team?: string;
  role?: string;
  runner?: string;
  /** Requested model/tier, or a model explicitly named by the runner command. */
  model?: string;
  /** Model settings passed to the runner process. A custom command may ignore them. */
  modelEnv?: Record<string, string>;
  /** 이 작업에게 준 스킬. */
  skills?: string[];
  /** 누가 처리하나 (core의 routeOf). 에이전트 노드만. */
  route?: Route;
  /** route를 사람이 읽는 이름으로 (ownerLabel): lead agent, team a/backend, role qa, 러너 이름. */
  owner?: string;
  /** 지금 맡고 있는 쪽 (멤버 이름 등). */
  claimedBy?: string;
  optional?: boolean;
  outputs?: string[];
  /** 마지막 상태 (지워진 노드는 removed). */
  status: string;
  /** 화면에 보일 단계 (phaseOf: status와 route에서). 지도 화면과 다시 읽을 속도가 모두 이 값을 쓴다. */
  phase: NodePhase;
  /** 승인 노드: 지금 열린 물음의 id. 화면의 답은 이 물음에만 붙는다. */
  ask?: string;
  /** 그 물음에서 고를 안과, 추천하는 것의 값. 고른 뒤에는 result에 그 값이 있다. */
  options?: ApprovalOption[];
  recommend?: string;
  /** 그 물음과 함께 알릴 것: 지난번에 물은 뒤 바뀐 파일, 지금 내용으로는 확인하지 못한 파일. */
  changed?: string[];
  unchecked?: string[];
  /** 승인 노드: 바뀐 파일이 바뀔 때 돌던, 승인받은 작업들. */
  during?: string[];
  /** 끝나기 전에 이 작업만 멈췄다. user: 사용자가 앱에서. command: msh stop <id>로. */
  stopped?: "user" | "command";
  /** 끝난 승인 노드: user면 사용자가 화면에서 직접 답했고, lead면 리드가 사용자의 답을 옮겨 적었다. */
  answeredBy?: "user" | "lead";
  /** 몇 번째 그래프 수정에서 생겼나 (0이면 plan). */
  origin: number;
  /** 몇 번째 그래프 수정에서 지워졌나. */
  removed?: number;
  result?: unknown;
  /** 지금 상태를 만든 시도의 요약 (끝난 노드만, result와 같은 규칙). 다시 도는 중이면 없다: 이전 시도의 것을 지금 실행에 붙이지 않는다. */
  summary?: string;
  segments: MapSegment[];
}

export interface MapPatch {
  t: number;
  ops: string[];
  added: string[];
  removed: string[];
}

export interface MapData {
  source?: string;
  graph?: string;
  /** 사용자가 요청한 일 (GraphSpec.title). */
  title?: string;
  /** 다음 계획으로 바뀐 지난 실행 (runs.ts의 pastMap). 더 바뀌지 않고 답할 수도 없다. */
  past?: true;
  /** 실행이 어떻게 됐나 (run-state.ts). 예전 데이터에는 없다. */
  state?: RunState;
  /** state를 설명하는 글 한 줄. */
  detail?: string;
  planId?: string;
  startedAt: string;
  /**
   * 계획부터의 초. 아직 열린 구간(도는 중, 기다리는 중)이 있으면 조회 시각까지, 다 끝났으면 마지막 이벤트까지.
   * 열린 구간의 끝은 이 값이다 (지도 UI가 막대를 여기까지 그린다).
   */
  duration: number;
  nodes: MapNode[];
  /**
   * 화면이 얼마나 자주 다시 읽을지 (지도 화면과 MCP가 모두 이것을 쓴다).
   * fast: 도는 노드, 맡은 노드, 곧 시작할 노드(명령, 헤드리스 러너)가 있다.
   * slow: 아직 안 끝났지만 지금은 사람·에이전트·팀원을 기다린다 (다른 세션이 바꿀 수 있다).
   * stop: 다 끝났다.
   */
  pace: Pace;
  patches: MapPatch[];
  /** 에이전트끼리 오간 질문과 답 (messages.ts). 없으면 뺀다. */
  messages?: MapMessage[];
  budget?: { usd?: number; agentRuns?: number; spent: { usd: number; runs: number }; reachedAt?: number };
  /** 노드가 쓰는 러너의 명령 (이름 → 명령). */
  runners?: Record<string, string>;
}

export type Pace = "fast" | "slow" | "stop";

/**
 * 노드 단계(phase)에서 정한다. working·queued가 있으면 fast, 사람·에이전트·멤버나 앞 노드를 기다리면 slow, 나머지는 stop.
 * phase가 없으면(예전 데이터) status와 route에서 계산한다.
 * pendingReshape: 워커가 적용할 모양 변경이 남았다 (곧 노드가 생기거나 바뀐다).
 */
export function paceOf(nodes: (Pick<MapNode, "status" | "kind" | "route"> & { phase?: NodePhase })[], pendingReshape = false): Pace {
  if (pendingReshape) return "fast";
  const phases = nodes.map((n) => n.phase ?? phaseOf(n));
  if (phases.some((p) => p === "working" || p === "queued")) return "fast";
  if (phases.some((p) => p === "pending" || p === "lead" || p === "user" || p === "member")) return "slow";
  return "stop";
}

/** 러너 명령에서 모델 이름을 읽는다 (--model x, --model=x, -m x). */
export function modelOf(command: string): string | undefined {
  return /(?:^|\s)(?:--model[=\s]+|-m\s+)["']?([\w.:/@-]+)/.exec(command)?.[1];
}

const SUMMARY_LINES = 6;
/** 명령의 출력은 앞의 몇 줄만 싣는다. 에이전트와 사용자가 쓴 글은 서식(표, 목록)이 끊기지 않게 줄 수로 자르지 않는다. */
const clip = (summary: string, kind: NodeKind) =>
  kind === "run" ? limitSummary(summary, 1024).split("\n").slice(0, SUMMARY_LINES).join("\n") : limitSummary(summary);

/** 열린 구간이 있는 상태와 그 구간의 종류. 노드는 이 상태에 있는 동안만 열린 구간을 가진다. */
const LIVE: Partial<Record<NodeStatus, "run" | "work" | "wait">> = { running: "run", claimed: "work", ready: "wait" };

/** now: 조회 시각 (ms). 열린 구간은 여기까지 잰다. */
export function buildMapData(events: TimedEvent[], graphName?: string, now = Date.now()): MapData | null {
  return mapSnapshot(events, graphName, now)?.map ?? null;
}

/** 지도와 인수인계가 같은 이벤트를 한 번만 재생하고, 같은 상태와 시간 구간을 사용한다. past: 다음 계획으로 바뀐 실행 (runs.ts). */
export function mapSnapshot(events: TimedEvent[], graphName?: string, now = Date.now(), past = false) {
  const current = currentPlan(events);
  if (!current) return null;
  const { index: first, event: plan } = current;
  const t0 = Date.parse(plan.ts);
  const at = (e: TimedEvent) => Math.max(0, (Date.parse(e.ts) - t0) / 1000);

  const specs = new Map<string, NodeSpec>();
  const origin = new Map<string, number>();
  const removedAt = new Map<string, number>();
  const segments = new Map<string, MapSegment[]>();
  const open = (id: string): MapSegment | undefined => {
    const list = segments.get(id) ?? [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.end === undefined) return list[i];
    return undefined;
  };
  const push = (id: string, s: MapSegment) => {
    const list = segments.get(id) ?? [];
    list.push(s);
    segments.set(id, list);
  };
  const patches: MapPatch[] = [];
  let graph: GraphSpec = plan.graph;
  for (const [id, n] of Object.entries(graph.nodes)) {
    specs.set(id, n);
    origin.set(id, 0);
  }
  let reachedAt: number | undefined;

  /** 그래프 수정 기록 (생긴 곳, 지워진 곳). 노드 상태와 따로 그래프 모양만 본다. */
  const recordPatch = (e: Extract<TimedEvent, { type: "patch" }>, t: number) => {
    const before = new Set(Object.keys(graph.nodes));
    graph = e.graph;
    const after = new Set(Object.keys(graph.nodes));
    const added = [...after].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !after.has(id));
    // rerun만 있는 수정도 언제 다시 돌렸는지 보이게 남긴다.
    patches.push({ t, ops: e.ops.map((o) => o.op), added, removed });
    const n = patches.length;
    for (const id of added) {
      origin.set(id, n);
      removedAt.delete(id);
    }
    // 한 패치 안에서 같은 ID를 삭제하고 다시 추가하면 전후 ID 목록은 같지만 새 노드다.
    for (const op of e.ops) {
      if (op.op === "remove" && after.has(op.id)) origin.set(op.id, n);
    }
    for (const id of removed) removedAt.set(id, n);
    for (const [id, spec] of Object.entries(graph.nodes)) specs.set(id, spec);
  };

  /**
   * 타임라인은 이벤트를 따로 해석하지 않고 deriveState가 낸 상태 변화만 그린다.
   * 도는 중·맡음·대기 상태를 떠나면 그 구간이 닫히고, 들어가면 새 구간이 열린다.
   * 받아들여진 finish의 결과(상태, 요약, 비용)는 그때 닫히는 구간에 붙는다.
   */
  const follow = (e: TimedEvent, changes: Transition[], nodes: ReadonlyMap<string, NodeState>) => {
    const t = at(e);
    if (e.type === "patch") recordPatch(e, t);
    if (e.type === "budget") reachedAt ??= t;
    for (const { id, from, to } of changes) {
      const result =
        e.type === "finish" && e.id === id
          ? { status: e.handedBack ? "stopped" as const : e.status, summary: clip(e.summary, nodeKind(specs.get(id)!)), ...(e.costUsd ? { costUsd: e.costUsd } : {}) }
          : undefined;
      const s = from && LIVE[from] ? open(id) : undefined;
      // 결과는 시도(run, work)에만 붙는다. 대기는 결과 없이 닫고, 대기에서 바로 끝냈으면(msh done/fail) 길이 0인 작업 구간에 결과를 둔다.
      // 결과 없이 닫힌 시도는 중단(stopped).
      if (s?.kind === "wait") {
        s.end = t;
        if (result) push(id, { kind: "work", start: t, end: t, ...result });
      } else if (s) Object.assign(s, { end: t }, result ?? { status: "stopped" });
      else if (result && (to === "cached" || to === "skipped")) push(id, { kind: to === "cached" ? "cache" : "skip", start: t, end: t, ...result });
      else if (result) push(id, { kind: "work", start: t, end: t, ...result }); // 맡은 기록 없이 결과만 (msh done)
      const kind = to && LIVE[to];
      if (kind) {
        const ns = nodes.get(id);
        const by = kind === "work" && ns ? holderOf(ns) : undefined;
        push(id, { kind, start: t, status: kind === "wait" ? "waiting" : "running", ...(by ? { by } : {}), ...(kind === "work" && ns?.claimClient ? { client: ns.claimClient } : {}) });
      }
    }
  };
  const state = deriveState(events, follow, first);

  const asks = new Map(pendingApprovals(state).map((a) => [a.id, a]));

  const last = events.at(-1)!;
  const live = [...segments.values()].some((list) => list.some((s) => s.end === undefined));
  const duration = live ? Math.max(at(last), (now - t0) / 1000) : at(last);
  const runners: Record<string, string> = {};
  const nodes: MapNode[] = [...specs].map(([id, n]) => {
    const segs = segments.get(id) ?? [];
    const resolved = resolveNodeRunner(graph, n);
    const kind = nodeKind(n);
    const route = kind !== "run" ? routeOf(graph, n) : undefined;
    const runner = route?.kind === "headless" ? route.runner : kind === "agent" ? "host" : undefined;
    const command = resolved?.command;
    if (runner && command) runners[runner] = command;
    // 노드의 model이 먼저 (러너가 환경 변수로 받는다), 없으면 러너 명령에 적힌 모델.
    const model = n.model ?? (command ? modelOf(command) : undefined);
    const ns = state.nodes.get(id);
    const ask = asks.get(id);
    const status = ns?.status ?? "removed";
    // 결과와 요약은 지금 상태를 만든 시도의 것만 (끝난 노드). 다시 도는 노드에 지난 시도의 것을 붙이지 않는다.
    const done = ns && isTerminal(ns.status) ? ns : undefined;
    const summary = done?.summary ? clip(done.summary, kind) : undefined;
    return {
      id,
      ...(n.title ? { title: n.title } : {}),
      kind,
      text: n.approve ?? n.agent ?? n.run ?? "",
      needs: n.needs ?? [],
      ...(n.team ? { team: n.team } : {}),
      ...(n.role ? { role: n.role } : {}),
      ...(runner ? { runner } : {}),
      ...(model ? { model } : {}),
      ...(resolved && n.model ? { modelEnv: resolved.modelEnv } : {}),
      ...(n.skills?.length ? { skills: n.skills } : {}),
      ...(route ? { route, owner: ownerLabel(route) } : {}),
      ...(ns && holderOf(ns) ? { claimedBy: holderOf(ns) } : {}),
      ...(n.optional ? { optional: true } : {}),
      ...(n.outputs ? { outputs: n.outputs } : {}),
      status,
      phase: phaseOf({ status, kind, ...(route ? { route } : {}) }),
      ...(ask ? { ask: ask.ask, ...(ask.options ? { options: ask.options } : {}), ...(ask.recommend !== undefined ? { recommend: ask.recommend } : {}), ...(ask.changed ? { changed: ask.changed } : {}), ...(ask.unchecked ? { unchecked: ask.unchecked } : {}), ...(ask.during ? { during: ask.during.map((by) => graph.nodes[by]?.title ?? by) } : {}) } : {}),
      ...(ns?.stopped ? { stopped: ns.stoppedBy ?? "command" as const } : {}),
      ...(kind === "approval" && (status === "succeeded" || status === "failed") ? { answeredBy: ns?.answeredVia ? "user" as const : "lead" as const } : {}),
      origin: origin.get(id) ?? 0,
      ...(removedAt.has(id) ? { removed: removedAt.get(id) } : {}),
      ...(done?.result !== undefined ? { result: done.result } : {}),
      ...(summary ? { summary } : {}),
      segments: segs,
    };
  });
  const budget = graph.budget;
  const messages = messagesOf(state, nodes, patches, (ts) => Math.max(0, (Date.parse(ts) - t0) / 1000));
  const pace = paceOf(nodes, !state.stopped && hasPendingReshape(state));
  const map: MapData = {
    ...judgeRun({ nodes, messages, pace }, state, past),
    ...(plan.source ? { source: plan.source } : {}),
    ...(graphName ? { graph: graphName } : {}),
    ...(graph.title ? { title: graph.title } : {}),
    planId: current.id,
    startedAt: plan.ts,
    duration,
    nodes,
    pace,
    patches,
    ...(messages.length ? { messages } : {}),
    ...(Object.keys(runners).length ? { runners } : {}),
    ...(budget || reachedAt !== undefined
      ? { budget: { ...(budget ?? {}), spent: budgetUse(events), ...(reachedAt !== undefined ? { reachedAt } : {}) } }
      : {}),
  };
  return { map, state };
}
