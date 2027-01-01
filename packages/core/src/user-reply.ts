import { answerApproval } from "./approval.js";
import { Refusal } from "./assign.js";
import type { TimedEvent } from "./events.js";
import { eventsSincePlan } from "./plan.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import { answerMessage } from "./talk.js";

/**
 * 사용자가 화면에서 직접 하는 답: 에이전트가 사용자에게 물은 질문과 승인 물음.
 *
 * 리드가 옮겨 적은 답(msh answer, approve, reject)과 규칙은 같고, 기록에 via가 남는 것만 다르다.
 * via를 남기는 길은 여기뿐이고 CLI 명령으로는 열지 않는다: 부르는 쪽은 화면의 요청만 넘겨야 한다.
 * 리드는 자기가 기록하지 않은 답을 모르므로 msh wait가 알려 준다 (userReplies).
 */
export type UserReply =
  | { kind: "answer"; message: string; text: string }
  | { kind: "approve" | "reject"; node: string; ask: string; text: string; /** 승인하며 고른 안의 값. 고를 안이 있는 물음이면 있어야 한다. */ choice?: string };

/** plan: 사용자가 보고 있던 계획. reasked: 그사이 근거가 바뀌어 기록하지 않고 다시 묻는다. */
export function replyAsUser(store: Store, plan: string, reply: UserReply): { reasked: boolean } {
  return store.withLock(() => {
    const state = deriveState(store.events());
    if (state.planId !== plan) throw new Refusal("old-ask", "the plan was replaced. Nothing was recorded.");
    if (reply.kind !== "answer") {
      const approved = reply.kind === "approve";
      const text = reply.text.trim() || (approved && reply.choice === undefined ? "Approved." : "");
      if (!text && !approved) throw new Error("say why you reject it");
      const { reasked } = answerApproval(store, reply.node, { ask: reply.ask, approved, text, choice: reply.choice, via: "map" });
      return { reasked };
    }
    // 리드가 답할 질문에 사용자의 이름으로 끼어들지 않는다. 화면은 사용자에게 온 질문에만 답장 칸을 낸다.
    if (!state.messages.find((m) => m.id === reply.message)?.user) throw new Refusal("not-open", `${reply.message} was not asked to the user. Nothing was recorded.`);
    answerMessage(store, reply.message, reply.text, undefined, "map");
    return { reasked: false };
  });
}

/** 사용자가 화면에서 한 답. 리드에게 알린다. */
export interface UserReplyNews {
  kind: UserReply["kind"];
  /** 승인 노드, 또는 질문한 작업. */
  node: string;
  message?: string;
  question: string;
  text: string;
  /** 승인하며 고른 안의 값. */
  choice?: string;
}

/** events[start..]에서 현재 계획의 답. */
export function userReplies(state: GraphState, events: TimedEvent[], start: number): UserReplyNews[] {
  const from = events.length - eventsSincePlan(events).length;
  return events.slice(Math.max(start, from)).flatMap((e): UserReplyNews[] => {
    if (e.type === "finish" && e.via) {
      return [{ kind: e.status === "succeeded" ? "approve" : "reject", node: e.id, question: state.graph?.nodes[e.id]?.approve ?? "", text: e.summary, ...(typeof e.result === "string" ? { choice: e.result } : {}) }];
    }
    if (e.type !== "answer" || !e.via) return [];
    const m = state.messages.find((x) => x.id === e.message);
    return m ? [{ kind: "answer", node: m.from!, message: m.id, question: m.text, text: e.text }] : [];
  });
}
