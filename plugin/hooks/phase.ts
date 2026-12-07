// 생성 파일: scripts/bundle.mjs가 packages/core/src/phase.ts를 복사한다. 고치지 말 것.
/**
 * 노드가 지금 어느 단계로 보이나. 상태(status)와 담당(route, core의 routeOf)만 보고 한 곳에서 정한다.
 * msh map --json이 노드마다 phase로 싣고, 다시 읽을 속도(paceOf), 지도 화면(packages/ui/app/phase.ts),
 * Claude 패널(plugin/hooks)이 모두 이것을 읽는다 (같은 판단을 화면마다 따로 하지 않게).
 *
 * 이 파일은 아무것도 import하지 않는다: 지도 화면은 브라우저 번들(@mshr/core/phase)로, 패널은 scripts/bundle.mjs가
 * 복사한 plugin/hooks/phase.ts로 같은 코드를 쓴다 (고치려면 이 파일을).
 */
export type NodePhase =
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

/** status: 노드 상태 (지워진 노드는 removed). route: 에이전트 노드를 누가 처리하나 (core의 routeOf). */
export interface PhaseInput {
  status: string;
  kind: "run" | "agent";
  route?: { kind: string; [field: string]: unknown };
}

export function phaseOf(n: PhaseInput): NodePhase {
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
