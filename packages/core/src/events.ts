import type { Budget, GraphSpec, PatchOp } from "./types.js";
import type { ApplyPlan } from "./worktree.js";

/** 사용자가 직접 답한 곳. map: 지도 화면. */
export type ReplyVia = "map";

/** 질문한 에이전트가 함께 적은 것: 지금 상황과 막힌 이유, 고를 답, 추천하는 답의 위치(0부터). */
export interface QuestionDetail {
  context?: string;
  options?: string[];
  recommended?: number;
}

/** [파일, 고치기 전 해시, 고친 뒤 해시]. 없던 파일이나 지운 파일이면 null. */
export type FileEdit = [file: string, before: string | null, after: string | null];

export type FinishStatus = "succeeded" | "failed" | "cached" | "skipped";

/** 승인 물음과 함께 사용자에게 알릴 것. */
export interface AskNews {
  /** 지난번에 물은 뒤 바뀐 파일. */
  changed?: string[];
  /** 확인하는 동안 계속 바뀌어, 지금 내용으로는 확인하지 못한 파일. */
  unchecked?: string[];
  /** 바뀐 파일이 모두 승인받은 이 작업들이 도는 동안 바뀌었다. 그 작업이 바꿨는지 밖에서 바꿨는지는 모른다. */
  during?: string[];
}

/** 이어 가는 승인의 답: 출력 해시와 고른 안. */
export interface GivenAnswer {
  outputHash: string;
  result?: unknown;
}

/** .mshr/events.jsonl 한 줄. 모든 상태는 이 로그를 재생해서 얻는다. */
export type Event =
  | { type: "plan"; planId?: string; graph: GraphSpec; source?: string }
  /** 실패/막힘/완료 상태를 지우고 그래프를 처음부터 다시 평가한다 (캐시가 성공한 노드를 건너뛴다).
   * 도는 노드와 맡긴 노드는 그대로 두고, 맡긴 노드는 상위 노드의 결과가 달라졌을 때만 거둔다.
   * ids가 있으면 그 노드만 다시 평가하고, 멈춘 그래프(msh stop)를 다시 움직이지는 않는다 (approval.ts).
   * before: 이 승인을 묻기 전에, 본 뒤에 파일이 바뀐 확인을 다시 하는 것이다.
   * lapsed: 승인한 뒤 파일이 바뀌어 다시 물어야 하는 승인. 그 물음과 답을 버린다. */
  | { type: "reset"; ids?: string[]; before?: string; lapsed?: string[] }
  /** 수정 연산 적용. graph는 적용 결과, reset은 다시 평가할 노드(바뀐 노드와 그 하위). */
  | { type: "patch"; ops: PatchOp[]; graph: GraphSpec; reset: string[]; force?: string[]; notes?: Record<string, string> }
  /**
   * msh stop. ids가 없으면 그래프 전체를 멈춘다: 돌던 노드는 대기로 돌아가고, 다음 reset(msh run)까지 워커가 아무것도 시작하지 않는다.
   * ids가 있으면 그 노드의 실행만 실패로 끝낸다. reason: 사람이 아니라 신호로 멈췄을 때 등의 이유.
   */
  | { type: "stop"; ids?: string[]; reason?: string; by?: "user" }
  /** 죽은 워커가 남긴 running 노드를 다시 대기 상태로. */
  | { type: "requeue"; ids: string[]; notes?: Record<string, string> }
  /**
   * 워커가 만든 이벤트(start, ready, 캐시·건너뛰기 finish)의 rev: 워커가 읽은 그래프 판(graphRev).
   * 그 사이 그래프가 바뀌었으면 상태에 반영되지 않는다 (옛 그래프로 계산한 키가 새 노드에 붙지 않게).
   */
  /** token: 헤드리스 agent 실행의 신원. 도는 동안 이 token으로 말하고 듣는다 (talk.ts). 결과는 여전히 워커가 기록한다. */
  | { type: "start"; id: string; key: string; rev?: number; token?: string }
  /** agent 노드가 캐시에 없어 에이전트가 처리해야 함. */
  | { type: "ready"; id: string; key: string; rev?: number; /** 승인 노드: 이 물음의 id (approval.ts). 답에 같은 id가 있어야 한다. */ ask?: string; /** 승인하면 이 답을 이어 간다: 이미 끝낸 명령을 되풀이하지 않는다 (approval-files.ts). */ continues?: GivenAnswer } & AskNews
  /**
   * 배정. token은 이 배정의 신원이고, 이 배정을 끝내거나 푸는 모든 기록에 같은 token이 있어야 한다.
   * by: 쥔 쪽 (멤버 이름, 리드면 없음). workspace, base: 이 배정의 작업 공간(멤버 worktree)과 맞춘 커밋 (반영의 시작점).
   * workspace는 늘 기록한다 (작업 공간이 없으면 null). 이 필드가 없는 멤버 배정은 예전 형식이라 완료를 받지 않는다.
   * more: 이 서브에이전트가 끝낸 뒤 스스로 더 가져가도 되는 작업 수. worker: 스스로 가져간 배정이면 그 서브에이전트의 첫 배정과 작업 (worker-log.ts).
   */
  | { type: "claim"; id: string; token: string; by?: string; session?: string; client?: string; workspace?: string | null; base?: string; takeover?: boolean; reset?: string[]; more?: number; worker?: { id: string; startedAs: string } }
  /** 이어서 할 작업을 찾던 서브에이전트(worker: 첫 배정의 token)가 가져갈 것이 없어 그만두었다. */
  | { type: "leave"; worker: string }
  /** budget에 닿아 새 헤드리스 agent 실행을 멈췄다 (리드를 깨운다). */
  | { type: "budget"; reason: string; limit: Budget; spent: { usd: number; runs: number } }
  /**
   * 워커가 적용하지 못한 모양 변경 (Reshape.key). 같은 그래프 판(rev)에서는 다시 시도하지 않는다.
   * plan, reset, patch가 그래프를 다시 평가하면 잊는다 (충돌을 치우면 다시 시도한다).
   */
  | { type: "reshape-failed"; key: string; reason: string; rev: number }
  /** 팀 노드가 다른 팀 영역의 파일을 바꿈 (리드에게 알릴 신호). */
  | { type: "touched"; node: string; team: string; files: string[]; outside: { file: string; owner: string }[] }
  /**
   * claim을 풀어 다시 ready로 (세션이 죽었거나 msh release). tokens: 노드별로 푼 배정 (다른 배정이면 무시).
   * 도는 헤드리스 실행의 token이면 그 실행은 스스로 끝날 때까지 돌고, 결과를 내는 대신 대기로 돌아간다.
   */
  | { type: "release"; ids: string[]; reason?: string; tokens?: Record<string, string> }
  /**
   * 에이전트끼리의 말 (talk.ts). message: 이 말의 번호. from, token: 보낸 작업과 그 배정 (없으면 리드). to: 받는 작업들 (없으면 리드).
   * question이면 answer를 기다린다. user: 사용자가 정할 질문. context, options, recommended: 답할 쪽이 알아야 할 것 (talk.ts의 QuestionDetail).
   */
  | ({ type: "message"; message: string; from?: string; token?: string; to?: string[]; user?: boolean; question?: boolean; text: string } & QuestionDetail)
  /** by: 답한 작업 (없으면 리드). via: 사용자가 그 화면에서 직접 답했다 (user-reply.ts). */
  | { type: "answer"; message: string; text: string; by?: string; via?: ReplyVia }
  /** 답할 배정(token)이 아직 답할 수 없어 나중에 답하겠다고 했다. text: 무엇이 정해져야 하는지. 질문은 열려 있다. */
  | { type: "defer"; message: string; text: string; token: string }
  /** 물어본 쪽이 답을 기다리지 않고 작업을 돌려놓았다. 답이 올 때까지 다시 맡기지 않는다. */
  | { type: "hand-back"; message: string; token: string }
  /** 이 배정이 읽은 말. ending: 작업을 끝내려다 읽었다. 답하지 않은 질문도 다시 보여 주었다. */
  | { type: "seen"; messages: string[]; token: string; ending?: true }
  /** 반영 예정: 쥔 쪽 작업 공간의 커밋 to를 본 트리에 반영하려 한다. plan: 파일마다 반영 전과 후 (worktree.ts planApply). */
  | { type: "stage"; id: string; token: string; to: string; plan: ApplyPlan }
  /** 체크포인트: 커밋 to까지 본 트리에 반영됐다. 다음 반영은 여기서부터. */
  | { type: "applied"; id: string; token: string; to: string }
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
      /** 노드가 남긴 구조화된 결과 (JSON). 승인 노드면 사용자가 고른 안의 값 (options.ts). */
      result?: unknown;
      /** agent 노드: 이 결과를 낸 배정의 token. */
      claim?: string;
      /** 이 배정을 끝낸 서브에이전트가 이어서 할 작업을 찾는다 (next-step.ts). */
      next?: true;
      /** 승인 노드: 이 답이 답한 물음의 id. */
      ask?: string;
      /** 승인 노드: 사용자가 그 화면에서 직접 답했다 (user-reply.ts). 없으면 리드가 사용자의 답을 옮겨 적은 것. */
      via?: ReplyVia;
      /** 실패한 까닭이 일이 아니라 내놓은 결과(JSON)다: 없거나, 읽을 수 없거나, 스키마에 맞지 않는다. */
      unfitResult?: true;
      /** 답을 기다리려고 작업을 돌려놓은 실행의 끝. summary는 다음 시도에 넘길 말이다. */
      handedBack?: true;
      /** 이 실행이 바꾼, 앞 노드의 파일 (later-edits.ts). */
      rewrote?: FileEdit[];
      /** 워커가 낸 캐시·건너뛰기 결과: 그때의 그래프 판. */
      rev?: number;
    };

export type TimedEvent = Event & { ts: string };
