import type { ResultSchema } from "./result-schema.js";

/** 그래프 파일(mshr.yaml / JSON)의 노드 정의. docs/design.md 1절 참고. */
export interface NodeSpec {
  /** 사람이 읽는 짧은 이름 (지도에 id 대신 크게 보인다). 캐시 키에는 들어가지 않는다. */
  title?: string;
  /** 셸 명령. 있으면 run 노드 (런타임이 실행). */
  run?: string;
  /** 에이전트 지시문. 있으면 agent 노드 (에이전트에게 넘김). */
  agent?: string;
  /**
   * 사용자에게 물을 말. 있으면 승인 노드: 사용자가 답할 때까지 아래 노드가 기다린다 (approval.ts).
   * 리드가 사용자에게 묻고 msh approve / msh reject로 답을 기록한다.
   */
  approve?: string;
  /**
   * 승인 노드에서 사용자가 고를 안. 목록이거나, 값 → 보일 글의 맵. 승인하려면 하나를 골라야 하고, 고른 값이 이 노드의 result가 된다 (options.ts).
   */
  options?: string[] | Record<string, string>;
  /** options 가운데 추천하는 것의 값. */
  recommend?: string;
  needs?: string[];
  /** 캐시 키에 포함할 파일 glob. */
  inputs?: string[];
  /**
   * 이 노드가 만드는 파일 glob (프로젝트 루트 기준). 있으면
   * - 성공했는데 걸리는 파일이 없으면 실패로 본다,
   * - 파일 내용이 출력 해시에 들어가 아래 노드가 바뀐 산출물을 알아챈다 (로그가 같아도),
   * - 캐시 적중이어도 지금 파일이 그때와 다르거나 지워졌으면 다시 실행한다.
   */
  outputs?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** 결과에 영향을 주는 바깥 환경 변수의 이름 (예: NODE_ENV). 값이 바뀌면 다시 실행한다. */
  envInputs?: string[];
  /** run 노드 제한 시간(초). */
  timeout?: number;
  /**
   * 출력 해시를 무엇으로 만들지. 하위 노드 캐시 키에 들어간다.
   * log(기본): 종료 코드 + 전체 출력. exit: 종료 코드만 (실행 시간이 찍히는 테스트처럼 출력이 매번 달라지는 명령용).
   */
  fingerprint?: "log" | "exit";
  /**
   * agent 노드를 누가 처리할지. 러너 이름(claude, codex 또는 그래프의 runners에 정의한 것)이면
   * msh가 헤드리스 에이전트를 직접 띄워 병렬로 실행한다. "host"면 호스트 에이전트에게 넘긴다(msh next).
   * 생략하면 그래프의 runner, 그것도 없으면 host.
   */
  runner?: string;
  /**
   * 이 노드를 맡는 팀 (수직: 프로덕트/기능 단위). 그 팀의 멤버가 처리한다.
   * 없으면 리드(호스트 에이전트) 몫이고, 리드가 직접 하거나 msh assign으로 배정한다.
   */
  team?: string;
  /**
   * 필요한 역할 (수평: frontend, backend 같은 직무). 팀이 있으면 그 팀 안에서, 팀이 없으면
   * 어느 팀이든 이 역할을 가진 멤버가 맡는다 (여러 팀에 걸친 일, 리뷰, 질문).
   */
  role?: string;
  /** 이 노드가 끝나면 이 역할의 다른 팀 멤버가 리뷰하는 노드(<id>-review)를 붙인다. */
  review?: string;
  /** 자동으로 붙은 리뷰 노드가 리뷰하는 노드. */
  reviewOf?: string;
  /** msh ask로 만든 질문 노드: 물어본 멤버(또는 lead). 답은 역할 노트에 남고 물어본 쪽에 전달된다. */
  askedBy?: string;
  questionId?: string;
  /** 물어본 멤버 세션의 id. 답은 이 세션이 지금도 등록돼 있을 때만 그 터미널로 보낸다. */
  askedSession?: string;
  /** msh ask --wait: 물어본 쪽이 답이 올 때까지 멈춰 있다 (자기 노드를 쥔 채로). 교착 판단에 쓴다. */
  askWaits?: boolean;
  /** 실패하면 자동으로 다시 실행할 횟수 (기본 0). agent 노드는 실패 요약을 피드백으로 받는다. */
  retries?: number;
  /** 요약에 쓸 줄을 고르는 정규식 (예: "SMOKE|pass|fail"). 없으면 마지막 몇 줄. */
  report?: string;
  /**
   * 이 노드(보통 검사)가 실패하면 여기 적은 위쪽 노드를 실패 요약을 노트로 붙여 다시 돌린다.
   * 횟수는 retries (기본 2). 손으로 하던 `msh rerun <앞 노드> --note "<검사 출력>"`을 대신한다.
   */
  fixes?: string | string[];
  /**
   * 이 노드가 남길 구조화된 결과(JSON). 있으면 노드는 $MSHR_RESULT 파일에 JSON을 써야 한다
   * (대화형 멤버는 msh done --result). 결과는 아래 노드의 프롬프트, $MSHR_UPSTREAM, each.from에 쓰인다.
   * 맵이면 JSON Schema이고 결과를 받을 때 맞춰 본다 (result-schema.ts). 문자열이면 설명일 뿐이고 맞춰 보지 않는다.
   */
  result?: string | ResultSchema;
  /** result가 그래프 수정안({ ops: [...] })이다. 끝나면 엔진이 적용한다 (자기와 자기 위쪽 노드는 못 바꾼다). */
  planner?: boolean;
  /** 조건: 거짓이면 이 노드는 skipped. 예: { from: judge, path: verdict, equals: "needs-work" } */
  when?: Condition;
  /** 실패해도 아래 노드를 막지 않는다 (아래에서는 끝난 것으로 본다). */
  optional?: boolean;
  /**
   * agent 노드의 모델: 등급(fast | default | deep) 또는 모델 이름. 등급은 클라이언트 커넥터와 내장 러너가
   * 그 클라이언트의 모델(또는 추론 강도)로 바꾼다 (model.ts). 바꾸면 노드를 다시 돌린다.
   */
  model?: string;
  /** msh가 띄우는 이 agent 노드가 웹에서 찾아보게 한다 (runners.ts의 webEnv). false면 앱에서 웹을 허락한 일에서도 이 노드만 막는다. */
  web?: boolean;
  /** 이 agent 노드의 결과를 다시 쓰는 기간: 30m, 12h, 7d (max-age.ts). 없으면 지시문과 입력이 그대로인 한 계속 쓴다. */
  maxAge?: string;
  /** 이 agent 노드에게 줄 스킬의 이름. 이 컴퓨터에 있는 것을 이름으로 찾는다 (upper.ts). 플러그인의 스킬은 <플러그인>:<스킬>. 내용이 바뀌면 노드를 다시 돌린다. */
  skills?: string[];
  /** 지시문, 명령, inputs, needs 안의 {이름}을 바꾼다. {id}는 노드 id. */
  vars?: Record<string, string>;
  /**
   * 이 항목마다 노드를 하나씩 만든다. 노드 id에 {이름}이 있어야 한다 (예: research-{tool}).
   * 다른 노드의 needs에 이 id(research-{tool})를 그대로 쓰면 만들어진 노드 전부를 기다린다.
   */
  each?: Record<string, string>[] | DynamicEach;
}

export interface TeamSpec {
  /** 이 팀이 책임지는 파일 glob. 팀끼리 겹칠 수 없고, 다른 팀이 건드리면 리드에게 알린다. */
  owns?: string[];
  /** 이 팀 노드를 대화형 멤버 대신 헤드리스 러너로 처리. */
  runner?: string;
  /** 이 팀만 다르게: org.isolation을 덮어쓴다. */
  isolation?: Isolation;
  description?: string;
}

export interface OrgLimits {
  /** 전체 멤버 수 상한 (기본 8). */
  maxMembers?: number;
  /** 팀당 멤버 수 상한 (기본 4). */
  maxPerTeam?: number;
  /** shared(기본): 모두 프로젝트 폴더에서 일한다. worktree: 멤버마다 git worktree에서 일하고 msh done 때 본 트리에 반영. */
  isolation?: Isolation;
  /** worktree에 본 트리 것을 링크해 함께 쓸 경로 (기본 ["node_modules"], 있을 때만). */
  share?: string[];
}

export type Isolation = "shared" | "worktree";

/** 헤드리스 에이전트 실행 방법. 프롬프트는 stdin과 MSHR_PROMPT_FILE로 전달된다. */
export interface RunnerSpec {
  command: string;
  /** 이 러너로 동시에 실행할 노드 수 상한. 기본 3. */
  max?: number;
}

/**
 * 실행 중에 펼치기: from 노드가 끝나면 그 결과(JSON)에서 목록을 꺼내 항목마다 노드를 만든다.
 * 결과가 바뀌면(from을 다시 돌려 목록이 달라지면) 다시 펼친다. 같은 항목의 노드는 상태와 캐시를 유지한다.
 */
export interface DynamicEach {
  from: string;
  /** 결과 안의 목록 위치 (점으로 구분, 예: "candidates"). 없으면 결과 자체가 목록. */
  path?: string;
}

export interface Condition {
  /** 결과(JSON)를 볼 노드. needs에 들어 있어야 한다. */
  from: string;
  /** 결과 안의 값 위치 (점으로 구분). 없으면 결과 전체. */
  path?: string;
  equals?: unknown;
  notEquals?: unknown;
  in?: unknown[];
  /** 값이 참이어야 (빈 목록, 0, "", false, null이 아님) 실행. 다른 비교가 없을 때 기본. */
  truthy?: boolean;
}

/** 펼쳐진 실행 중 템플릿: 다시 펼칠 때 쓴다. */
export interface TemplateRecord {
  node: NodeSpec;
  instances: string[];
  /** 펼칠 때 쓴 목록의 해시. 바뀌면 다시 펼친다. */
  listHash: string;
  /** 이 템플릿의 노드를 기다리는 노드 (needs/fixes). 목록이 비어도 다시 펼칠 때 찾을 수 있게. */
  waiters: string[];
}

/**
 * msh가 띄우는 헤드리스 agent 실행의 상한 (마지막 plan 이후 합계). 닿으면 새 agent 실행을 멈추고 msh wait가 리드를 깨운다.
 * 이미 돌고 있는 실행은 끝까지 간다. run 노드와 호스트·대화형 멤버가 처리하는 노드는 막지 않는다.
 */
export interface Budget {
  /** 러너가 알려 준 비용(USD) 합계 상한. 비용을 알려 주지 않는 러너에는 agentRuns를 쓴다. */
  usd?: number;
  /** agent 실행 횟수 상한 (재시도와 자동 돌려보내기 포함). */
  agentRuns?: number;
}

export interface GraphSpec {
  version: 1;
  /** 이 실행으로 사용자가 요청한 일을 한 줄로. 작업 목록과 지도 제목에 보인다. 캐시 키에는 들어가지 않는다. */
  title?: string;
  /** 헤드리스 agent 실행 상한. */
  budget?: Budget;
  /** agent 노드의 기본 러너. */
  runner?: string;
  /** 팀 정의. 멤버는 실행 중에 붙는다 (msh members up, msh work). */
  teams?: Record<string, TeamSpec>;
  /** 조직 안전장치. */
  org?: OrgLimits;
  /** 러너 정의. 내장 프리셋(claude, codex)을 덮어쓸 수도 있다. */
  runners?: Record<string, RunnerSpec | string>;
  nodes: Record<string, NodeSpec>;
  /** 실행 중에 펼친 템플릿 (each.from). 엔진이 관리한다. */
  templates?: Record<string, TemplateRecord>;
  /** 적용한 계획 노드의 결과 해시 (같은 수정안을 두 번 적용하지 않게). 엔진이 관리한다. */
  planned?: Record<string, string>;
}

export type NodeKind = "run" | "agent" | "approval";

export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "claimed"
  | "succeeded"
  | "cached"
  | "failed"
  | "blocked"
  /** when이 거짓이었거나, 기다리던 노드가 모두 skipped. 아래 노드에는 성공처럼 보인다. */
  | "skipped";

/** msh patch 수정 연산. docs/design.md 3절 참고. */
export type PatchOp =
  | { op: "add"; id: string; node: NodeSpec }
  | { op: "remove"; id: string }
  /** 노드의 팀/역할을 바꾼다 (결과는 그대로, 아직 안 끝난 노드의 담당만 바뀜). null이면 리드 몫으로. */
  /** keepClaim: 맡은 멤버가 같이 옮겨 갈 때(팀 합치기) 진행 중인 claim을 풀지 않는다. */
  | { op: "assign"; id: string; team: string | null; role?: string | null; keepClaim?: boolean }
  /** 그래프의 budget을 바꾼다 (null이면 없앤다). */
  | { op: "budget"; budget: Budget | null }
  /** 팀 추가/수정, null이면 삭제 (그 팀 노드는 리드 몫이 된다). */
  | { op: "team"; name: string; team: TeamSpec | null }
  | { op: "replace"; id: string; node: NodeSpec }
  | { op: "rewire"; id: string; needs: string[] }
  /** note: 다시 실행할 agent 노드에게 줄 피드백 (예: 이전 시도가 실패한 이유). */
  | { op: "rerun"; id: string; note?: string }
  /** 실행 중 템플릿을 항목 목록으로 (다시) 펼친다. 엔진이 each.from 노드의 결과로 만든다. */
  | { op: "expand"; id: string; entries: Record<string, string>[]; listHash: string }
  /** 계획 노드의 수정안을 적용했다는 표시 (엔진이 수정안과 함께 넣는다). */
  | { op: "planned"; id: string; hash: string };
