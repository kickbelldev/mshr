/**
 * 노드가 지금 화면에서 어느 단계로 보이나. 상태(status)와 담당(route, core의 routeOf)만 보고 한 곳에서 정한다:
 * 머리말의 진행 막대·할 일 줄, 노드 카드, 상세 칩이 모두 이것을 쓴다 (같은 판단을 따로 하지 않게).
 */
import type { MapNode } from "@mshr/core";

export type Phase =
  /** succeeded, cached, skipped */
  | "done"
  | "failed"
  /** 앞 노드가 실패해서 못 돈다 */
  | "blocked"
  /** running, claimed */
  | "working"
  /** 곧 시작한다: run 노드, 헤드리스 러너의 에이전트 노드 */
  | "queued"
  /** 리드 에이전트가 맡아 주기를 기다린다 */
  | "lead"
  /** 팀·역할 멤버가 맡아 주기를 기다린다 */
  | "member"
  /** 앞 노드를 기다린다 */
  | "pending"
  | "removed";

type PhaseInput = Pick<MapNode, "status" | "kind" | "route">;

export function phaseOf(n: PhaseInput): Phase {
  switch (n.status) {
    case "succeeded":
    case "cached":
    case "skipped":
      return "done";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "running":
    case "claimed":
      return "working";
    case "removed":
      return "removed";
    case "ready":
      if (n.kind !== "agent" || n.route?.kind === "headless") return "queued";
      return n.route?.kind === "lead" ? "lead" : "member";
    default:
      return "pending";
  }
}

/** 사람이 손을 써야 하는 단계: 할 일 줄에 이 순서로 올린다. */
export const ATTENTION: Phase[] = ["failed", "lead", "member"];

/** 진행 막대의 칸 순서 (왼쪽부터). 지워진 노드는 세지 않는다. */
export const PROGRESS: Phase[] = ["done", "failed", "blocked", "working", "lead", "member", "queued", "pending"];

/** 카드처럼 좁은 곳에 쓰는 짧은 이름. 누가 맡는지는 따로 적는다. */
export const PHASE_SHORT: Record<Phase, string> = {
  done: "done",
  failed: "failed",
  blocked: "blocked",
  working: "working",
  queued: "queued",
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
  lead: "waiting for lead agent",
  member: "waiting for members",
  pending: "pending",
  removed: "removed",
};
