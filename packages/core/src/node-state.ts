import type { ReplyVia } from "./events.js";
import type { GraphSpec, NodeStatus } from "./types.js";
import type { ApplyPlan } from "./worktree.js";

/** 노드 하나의 상태와, 그것을 읽는 규칙. 규칙마다 여기에 하나씩만 둔다. 이벤트를 재생해 이 상태를 만드는 일은 state.ts가 한다. */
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
  /** 사용자가 앱에서 이 작업만 멈췄다. 리드가 스스로 다시 돌리지 않게 알린다. */
  stoppedBy?: "user";
  startedAt?: string;
  finishedAt?: string;
  /** 승인 노드: 사용자가 그 화면에서 직접 답했다. */
  answeredVia?: ReplyVia;
  /** 이 그래프에서 실제로 실행된 횟수 (캐시 제외)와 누적 비용. */
  attempts?: number;
  totalCostUsd?: number;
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
export function isCurrentRun(state: { nodes: ReadonlyMap<string, NodeState> }, id: string, key: string): boolean {
  const ns = state.nodes.get(id);
  return ns?.status === "running" && ns.key === key;
}

/** 아래를 막는 실패: optional이 아닌 노드의 실패. 막힘 표시(markBlocked)와 대기 종료(wait)가 같은 규칙을 쓴다. */
export function isRequiredFailure(graph: GraphSpec | null, nodes: ReadonlyMap<string, NodeState>, id: string): boolean {
  return nodes.get(id)?.status === "failed" && graph?.nodes[id]?.optional !== true;
}
