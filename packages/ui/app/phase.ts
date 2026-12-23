/**
 * 노드가 지금 화면에서 어느 단계로 보이나. 판단은 core가 한 곳(@mshr/core/phase의 phaseOf)에서 하고,
 * msh map --json이 노드마다 phase로 싣는다. 화면은 그 값을 읽고(없는 예전 데이터만 phaseOf로 계산),
 * 여기에는 화면에만 쓰는 순서와 이름만 둔다: 머리말의 진행 막대·할 일 줄, 노드 카드, 상세 칩이 모두 이것을 쓴다.
 * 브라우저 번들이므로 core의 Node 전용 모듈을 끌어오지 않는 하위 경로(@mshr/core/phase)에서 가져온다.
 */
import { phaseOf, type NodePhase } from "@mshr/core/phase";

export { phaseOf };
export type Phase = NodePhase;

/** 사람이 손을 써야 하는 단계: 할 일 줄에 이 순서로 올린다. */
export const ATTENTION: Phase[] = ["user", "failed", "lead", "member"];

/** 진행 막대의 칸 순서 (왼쪽부터). 지워진 노드는 세지 않는다. */
export const PROGRESS: Phase[] = ["done", "failed", "blocked", "working", "user", "lead", "member", "queued", "pending"];

/** 카드처럼 좁은 곳에 쓰는 짧은 이름. 누가 맡는지는 따로 적는다. */
export const PHASE_SHORT: Record<Phase, string> = {
  done: "done",
  failed: "failed",
  blocked: "blocked",
  working: "working",
  queued: "queued",
  user: "needs approval",
  lead: "waiting",
  member: "waiting",
  pending: "pending",
  removed: "removed",
};

/** 진행 막대·할 일 줄의 설명. */
export const PHASE_LABEL: Record<Phase, string> = {
  done: "done",
  failed: "failed",
  blocked: "blocked",
  working: "running",
  queued: "queued",
  user: "waiting for your approval",
  lead: "waiting for lead agent",
  member: "waiting for members",
  pending: "pending",
  removed: "removed",
};
