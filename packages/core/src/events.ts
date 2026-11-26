import type { GraphSpec } from "./types.js";

export type FinishStatus = "succeeded" | "failed" | "cached";

/** .mshr/events.jsonl 한 줄. 모든 상태는 이 로그를 재생해서 얻는다. */
export type Event =
  | { type: "plan"; graph: GraphSpec }
  /** 실패/막힘/완료 상태를 지우고 그래프를 처음부터 다시 평가한다 (캐시가 성공한 노드를 건너뛴다). */
  | { type: "reset" }
  | { type: "start"; id: string; key: string }
  /** agent 노드가 캐시에 없어 에이전트가 처리해야 함. */
  | { type: "ready"; id: string; key: string }
  | { type: "claim"; id: string; token: string }
  | {
      type: "finish";
      id: string;
      status: FinishStatus;
      key?: string;
      outputHash?: string;
      exitCode?: number;
      summary: string;
    };

export type TimedEvent = Event & { ts: string };
