import type { Budget, GraphSpec, PatchOp } from "./types.js";

export type FinishStatus = "succeeded" | "failed" | "cached" | "skipped";

/** .mshr/events.jsonl 한 줄. 모든 상태는 이 로그를 재생해서 얻는다. */
export type Event =
  | { type: "plan"; graph: GraphSpec; source?: string }
  /** 실패/막힘/완료 상태를 지우고 그래프를 처음부터 다시 평가한다 (캐시가 성공한 노드를 건너뛴다). */
  | { type: "reset" }
  /** 수정 연산 적용. graph는 적용 결과, reset은 다시 평가할 노드(바뀐 노드와 그 하위). */
  | { type: "patch"; ops: PatchOp[]; graph: GraphSpec; reset: string[]; force?: string[]; notes?: Record<string, string> }
  /** 죽은 워커가 남긴 running 노드를 다시 대기 상태로. */
  | { type: "requeue"; ids: string[]; notes?: Record<string, string> }
  | { type: "start"; id: string; key: string }
  /** agent 노드가 캐시에 없어 에이전트가 처리해야 함. */
  | { type: "ready"; id: string; key: string }
  /** by: claim한 세션 이름 (호스트면 없음). */
  /**
   * by: claim한 쪽 이름. owner: member(팀 멤버 세션) | client(리드 클라이언트의 서브에이전트) | 없음(리드 자신).
   * until: 이 시각(ISO)까지 끝내지 않으면 claim이 풀린다 (클라이언트 서브에이전트용 기한).
   */
  | { type: "claim"; id: string; token: string; by?: string; owner?: ClaimOwner; until?: string }
  /** budget에 닿아 새 헤드리스 agent 실행을 멈췄다 (리드를 깨운다). */
  | { type: "budget"; reason: string; limit: Budget; spent: { usd: number; runs: number } }
  /** 팀 노드가 다른 팀 영역의 파일을 바꿈 (리드에게 알릴 신호). */
  | { type: "touched"; node: string; team: string; files: string[]; outside: { file: string; owner: string }[] }
  /** claim을 풀어 다시 ready로 (세션이 죽었거나 msh release). */
  /** tokens: 노드별로 풀 claim의 토큰. 있으면 그 claim일 때만 푼다 (그 사이 다시 넘어간 claim은 그대로). */
  | { type: "release"; ids: string[]; reason?: string; tokens?: Record<string, string> }
  | {
      type: "finish";
      id: string;
      status: FinishStatus;
      key?: string;
      outputHash?: string;
      exitCode?: number;
      summary: string;
      /** 헤드리스 러너가 알려 준 비용(USD). */
      costUsd?: number;
      /** 노드가 남긴 구조화된 결과 (JSON). */
      result?: unknown;
      /** 이 결과를 낸 claim의 토큰. 있으면 지금 claim과 같을 때만 받는다 (넘겨받은 뒤 늦게 온 이전 담당자의 결과는 버린다). */
      claim?: string;
    };

export type ClaimOwner = "member" | "client";

export type TimedEvent = Event & { ts: string };
