import { descendants } from "./graph.js";
import { assertPlan } from "./plan.js";
import { mshCommand } from "./commands.js";
import type { Event, FileEdit } from "./events.js";
import { deriveState, type GraphState } from "./state.js";
import { activeToken, type NodeState } from "./node-state.js";
import type { Store } from "./store.js";
import type { ApplyPlan } from "./worktree.js";

/**
 * 배정 상태 기계. agent 노드의 배정을 바꾸는 이벤트(claim, release, stage, applied, 배정의 finish)는
 * 이 파일의 decide만 만들고, transition만 기록한다. 아래 표에 없는 전이는 Refusal로 거절한다.
 *
 *   ready              --claim-->     claimed    (새 token)
 *   ready|failed|claimed --takeover--> claimed   (리드, 새 token, 이전 배정은 끝남)
 *   claimed            --revoke-->    ready      (msh release, 멤버 종료, 재배정: 잠금 안에서 본 token으로)
 *   claimed            --yield-->     ready      (msh hand-back, 같은 token. 도는 헤드리스 실행이면 끝날 때 pending)
 *   claimed            --stage-->     claimed    (반영 예정 커밋과 반영 계획 기록, 같은 token)
 *   claimed            --applied-->   claimed    (반영 확인 체크포인트, 같은 token, stage한 커밋)
 *   claimed            --finish-->    succeeded  (같은 token, 반영 예정이 모두 확인됐을 때. 예전 형식의 멤버 배정은 거절)
 *   claimed            --fail-->      failed     (같은 token)
 *   어느 상태든        --plan/patch/rerun--> pending  (그래프 쪽 무효화: 이전 token은 죽는다)
 *   claimed            --reset-->     claimed    (같은 token. 상위 노드를 다시 평가한 결과가 다르면 그때 pending)
 *
 * 토큰 없이 배정을 끝내는 길은 없다. 리드가 직접 끝낼 때는 takeover로 자기 token을 받는다.
 */

export type Command =
  /**
   * 준비된 노드를 쥔다. by, session: 멤버 이름과 그 세션 id (리드면 둘 다 없음).
   * workspace, base: 멤버 worktree 경로와 맞춘 커밋. 완료 때 이 배정에 확정된 값을 그대로 쓴다 (members.json을 다시 찾지 않는다).
   * client: 리드가 자기 클라이언트의 서브에이전트에게 넘기려고 쥔 배정이면 그 클라이언트 이름 (client.ts).
   * more: 그 서브에이전트가 스스로 더 가져가도 되는 작업 수. worker: 스스로 가져간 배정이면 그 서브에이전트 (next-step.ts).
   */
  | { type: "claim"; id: string; token: string; by?: { name: string; session: string }; client?: string; workspace?: string; base?: string; more?: number; worker?: { id: string; startedAs: string } }
  /** 리드가 노드를 직접 맡는다 (실패한 노드를 고쳐 끝내거나, 쥔 쪽 대신 끝낼 때). */
  | { type: "takeover"; id: string; token: string; planId: string }
  /**
   * 배정을 거둔다. ids를 주면 그 노드들, session을 주면 그 멤버 세션이 쥔 노드 전부 (같은 이름의 다른 세션 것은 아니다).
   * token은 잠금 안에서 본 것을 쓴다.
   */
  | { type: "revoke"; ids: string[]; reason: string }
  | { type: "revoke"; claims: { id: string; claim: string }[]; reason: string }
  | { type: "revoke"; session: string; reason: string }
  /** 하던 쪽이 답을 기다리려고 작업을 스스로 돌려놓는다. 배정이면 바로, 헤드리스 실행이면 그 실행이 끝날 때 돌아간다. */
  | { type: "yield"; id: string; token: string; reason: string }
  | { type: "stage"; id: string; token: string; to: string; plan: ApplyPlan }
  | { type: "applied"; id: string; token: string; to: string }
  | {
      type: "finish";
      id: string;
      token: string;
      outputHash: string;
      summary: string;
      result?: unknown;
      /** 이어서 할 작업을 찾는다. 리드가 허락한 수가 남은 서브에이전트일 때만 기록한다. */
      next?: boolean;
      rewrote?: FileEdit[];
    }
  | { type: "fail"; id: string; token: string; reason: string; rewrote?: FileEdit[] };

/** 표에 없는 전이. 아무것도 기록되지 않았다. */
export class Refusal extends Error {
  constructor(
    readonly code: "not-agent" | "not-ready" | "not-yours" | "unconfirmed-apply" | "not-staged" | "old-claim" | "not-approval" | "old-ask" | "not-open",
    message: string,
  ) {
    super(message);
    this.name = "Refusal";
  }
}

const isAgent = (state: GraphState, id: string) => state.graph?.nodes[id]?.agent !== undefined && state.nodes.has(id);

/** token이 지금 이 노드의 배정인가. 그 노드 상태, 아니면 왜 아닌지 알려 주는 Refusal. */
export function held(state: GraphState, id: string, token: string): NodeState {
  if (!isAgent(state, id)) throw new Refusal("not-agent", `not an agent node: ${id}`);
  const ns = state.nodes.get(id)!;
  if (ns.status === "claimed" && ns.claimToken === token) return ns;
  if (ns.status === "running" && ns.runToken === token) {
    throw new Refusal("not-yours", `msh records the result of ${id} itself when your reply ends, so there is nothing to run. Nothing was recorded; end your reply with DONE or FAILED: <reason>.`);
  }
  const now = ns.status === "claimed" ? "it was handed to someone else" : `it is now ${ns.status}`;
  throw new Refusal(
    "not-yours",
    `node ${id} is no longer assigned to you (your claim expired, was released or taken over, and ${now}). Nothing was recorded; stop working on it.`,
  );
}

/**
 * token으로 이 노드를 성공으로 끝낼 수 있는 배정인가 (반영 확인 전 검사). 예전 형식의 멤버 배정은 작업 공간을 알 수 없어
 * 변경이 빠진 채 성공할 수 있으므로 받지 않는다: 풀고(msh release) 다시 받게 한다.
 */
export function finishable(state: GraphState, id: string, token: string): NodeState {
  const ns = held(state, id, token);
  if (ns.claimedBy !== undefined && ns.claimWorkspace === undefined) {
    throw new Refusal(
      "old-claim",
      `node ${id} was assigned by an older msh that did not record ${ns.claimedBy}'s workspace, so its changes cannot be applied. Nothing was recorded; run ${mshCommand("release")} ${id} and have it claimed again.`,
    );
  }
  return ns;
}

/** 명령이 지금 상태에서 허용되면 기록할 이벤트들. 아니면 Refusal. 파일도 git도 만지지 않는 순수 함수. */
export function decide(state: GraphState, cmd: Command): Event[] {
  switch (cmd.type) {
    case "claim": {
      if (!isAgent(state, cmd.id)) throw new Refusal("not-agent", `not an agent node: ${cmd.id}`);
      const ns = state.nodes.get(cmd.id)!;
      if (ns.status !== "ready") throw new Refusal("not-ready", `node ${cmd.id} is ${ns.status}, not ready`);
      if ((cmd.workspace === undefined) !== (cmd.base === undefined)) throw new Refusal("not-ready", `claim of ${cmd.id}: a workspace needs its base commit`);
      return [
        {
          type: "claim",
          id: cmd.id,
          token: cmd.token,
          ...(cmd.by ? { by: cmd.by.name, session: cmd.by.session } : {}),
          ...(cmd.client ? { client: cmd.client } : {}),
          // 작업 공간은 늘 기록한다 (없으면 null): 이 필드가 없는 배정은 예전 형식이다.
          workspace: cmd.workspace ?? null,
          ...(cmd.workspace ? { base: cmd.base! } : {}),
          ...(cmd.more ? { more: cmd.more } : {}),
          ...(cmd.worker ? { worker: cmd.worker } : {}),
        },
      ];
    }
    case "takeover": {
      assertPlan(state.planId, cmd.planId);
      if (!isAgent(state, cmd.id)) throw new Refusal("not-agent", `not an agent node: ${cmd.id}`);
      const ns = state.nodes.get(cmd.id)!;
      if (!["ready", "failed", "claimed"].includes(ns.status)) {
        throw new Refusal("not-ready", `node ${cmd.id} is ${ns.status}; only a ready, claimed or failed node can be taken over`);
      }
      // 선택 노드가 실패한 뒤에는 이미 그 실패를 읽은 작업이 있을 수 있다.
      // 배정과 무효화를 한 이벤트로 기록해야 도중에 멈춰도 옛 결과가 남지 않는다.
      const reset = ns.status === "failed" && state.graph!.nodes[cmd.id]!.optional
        ? [...descendants(state.graph!, [cmd.id])].filter((id) => id !== cmd.id)
        : [];
      return [{ type: "claim", id: cmd.id, token: cmd.token, workspace: null, takeover: true, ...(reset.length ? { reset } : {}) }];
    }
    case "revoke": {
      // 세션으로 거둘 때는 명시적인 세션 id만 받는다 (없음을 "세션 없는 배정 = 리드"와 같게 읽지 않는다).
      if (!("ids" in cmd) && !("claims" in cmd) && (typeof cmd.session !== "string" || cmd.session === "")) throw new Error("revoke by session needs a session id");
      const ids = [...state.nodes]
        .filter(([id, ns]) => {
          if (ns.status !== "claimed") return false;
          if ("claims" in cmd) return cmd.claims.some((t) => t.id === id && !!t.claim && t.claim === ns.claimToken);
          return "ids" in cmd ? cmd.ids.includes(id) : ns.claimSession === cmd.session;
        })
        .map(([id]) => id);
      if (ids.length === 0) return [];
      const tokens = Object.fromEntries(ids.map((id) => [id, state.nodes.get(id)!.claimToken ?? ""]));
      return [{ type: "release", ids, reason: cmd.reason, tokens }];
    }
    case "yield": {
      if (activeToken(state.nodes.get(cmd.id)) !== cmd.token) held(state, cmd.id, cmd.token);
      return [{ type: "release", ids: [cmd.id], reason: cmd.reason, tokens: { [cmd.id]: cmd.token } }];
    }
    case "stage": {
      held(state, cmd.id, cmd.token);
      return [{ type: "stage", id: cmd.id, token: cmd.token, to: cmd.to, plan: cmd.plan }];
    }
    case "applied": {
      const ns = held(state, cmd.id, cmd.token);
      if (ns.staged !== cmd.to) throw new Refusal("not-staged", `node ${cmd.id}: ${cmd.to.slice(0, 10)} was not staged for applying`);
      return [{ type: "applied", id: cmd.id, token: cmd.token, to: cmd.to }];
    }
    case "finish": {
      const ns = finishable(state, cmd.id, cmd.token);
      if (ns.staged !== undefined && ns.staged !== ns.checkpoint) {
        throw new Refusal("unconfirmed-apply", `node ${cmd.id}: changes staged for the main tree were not confirmed as applied; run ${mshCommand("done")} again`);
      }
      return [
        {
          type: "finish",
          id: cmd.id,
          status: "succeeded",
          key: ns.key,
          outputHash: cmd.outputHash,
          summary: cmd.summary,
          ...(cmd.result !== undefined ? { result: cmd.result } : {}),
          claim: cmd.token,
          ...(cmd.rewrote ? { rewrote: cmd.rewrote } : {}),
          ...(cmd.next && [...state.workers.values()].some((w) => w.token === cmd.token && w.more > 0) ? { next: true as const } : {}),
        },
      ];
    }
    case "fail": {
      const ns = held(state, cmd.id, cmd.token);
      return [{ type: "finish", id: cmd.id, status: "failed", key: ns.key, summary: cmd.reason, claim: cmd.token, ...(cmd.rewrote ? { rewrote: cmd.rewrote } : {}) }];
    }
  }
}

/** 잠금 안에서 지금 상태를 읽고, decide가 허용한 이벤트를 기록한다. 기록한 이벤트를 돌려준다. */
export function transition(store: Store, cmd: Command): Event[] {
  return store.withLock(() => {
    const events = decide(deriveState(store.events()), cmd);
    for (const e of events) store.append(e);
    return events;
  });
}
