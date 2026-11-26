/** 그래프 파일(mshr.yaml / JSON)의 노드 정의. docs/design.md 1절 참고. */
export interface NodeSpec {
  /** 셸 명령. 있으면 run 노드 (런타임이 실행). */
  run?: string;
  /** 에이전트 지시문. 있으면 agent 노드 (에이전트에게 넘김). */
  agent?: string;
  needs?: string[];
  /** 캐시 키에 포함할 파일 glob. */
  inputs?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** run 노드 제한 시간(초). */
  timeout?: number;
  /**
   * 출력 해시를 무엇으로 만들지. 하위 노드 캐시 키에 들어간다.
   * log(기본): 종료 코드 + 전체 출력. exit: 종료 코드만 (실행 시간이 찍히는 테스트처럼 출력이 매번 달라지는 명령용).
   */
  fingerprint?: "log" | "exit";
}

export interface GraphSpec {
  version: 1;
  nodes: Record<string, NodeSpec>;
}

export type NodeKind = "run" | "agent";

export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "claimed"
  | "succeeded"
  | "cached"
  | "failed"
  | "blocked";

/** msh patch 수정 연산. docs/design.md 3절 참고. */
export type PatchOp =
  | { op: "add"; id: string; node: NodeSpec }
  | { op: "remove"; id: string }
  | { op: "replace"; id: string; node: NodeSpec }
  | { op: "rewire"; id: string; needs: string[] }
  | { op: "rerun"; id: string };
