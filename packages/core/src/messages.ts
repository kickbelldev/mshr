import { limitSummary } from "./summary-limit.js";
import type { QuestionDetail } from "./events.js";
import { detailOf } from "./message-log.js";
import { answeredBy, LEAD, USER, waitsOn } from "./talk.js";
import type { NodeSpec } from "./types.js";
import type { GraphState } from "./state.js";
import type { MapNode, MapPatch } from "./map.js";

/** 말을 주고받는 쪽. node: 그 에이전트가 쥔 작업. name: 작업으로 가리킬 수 없는 멤버나 역할. */
export type MapParty = { kind: "lead" } | { kind: "user" } | { kind: "agent"; node?: string; name?: string };

/** 에이전트끼리 오간 질문과 답. 지도 화면은 이것만 읽고 질문 노드를 따로 해석하지 않는다. */
export interface MapMessage extends QuestionDetail {
  id: string;
  /** 물은 시각 (계획부터의 초). */
  t: number;
  from: MapParty;
  to: MapParty[];
  text: string;
  /** 아직 답이 없는 질문이면, 지금 답할 쪽. 받는 에이전트가 떠나면 to와 달리 리드가 된다. */
  waitingOn?: MapParty;
  /** 물어본 쪽이 떠나 답 없이 끝난 질문. */
  closed?: true;
  /** 답이 와야 이어서 할 수 있는 작업. 화면은 이 작업을 답을 기다리는 것으로 보인다. */
  waits?: string;
  answer?: { t: number; by: MapParty; text: string };
}

const TAIL = "\nAnswer it in your summary (concise, concrete). Do not change files unless the question asks you to.";
const head = (asker: string, role: string) => `Question from ${asker} for the ${role} role: `;

/** 답할 에이전트에게 줄 질문 노드의 프롬프트. */
export const questionPrompt = (asker: string, role: string, text: string) => head(asker, role) + text + TAIL;

/** 프롬프트에서 물어본 말만 꺼낸다. 다른 모양이면(직접 쓴 노드) 전체를 돌려준다. */
export function questionText(node: NodeSpec): string {
  const text = node.agent ?? "";
  const start = head(node.askedBy ?? "", node.role ?? "");
  return text.startsWith(start) ? text.slice(start.length).replace(TAIL, "") : text;
}

const named = (name = "lead", node?: string): MapParty =>
  name === "lead" ? { kind: "lead" } : { kind: "agent", name, ...(node ? { node } : {}) };

const step = (node?: string): MapParty => (node === undefined ? { kind: "lead" } : { kind: "agent", node });
const party = (name: string): MapParty => (name === USER ? { kind: "user" } : name === LEAD ? { kind: "lead" } : step(name));
/** 답할 글이므로 결과 요약과 같은 길이까지 싣는다. */
const clip = (text: string) => limitSummary(text);

/** 일하는 에이전트가 주고받은 말 (msh tell, ask, answer). 토큰과 읽음 기록은 싣지 않는다. */
function talkOf(state: GraphState, at: (ts: string) => number): MapMessage[] {
  return state.messages.map((m) => {
    const on = m.open ? waitsOn(m) : undefined;
    return {
      id: m.id,
      t: at(m.ts),
      from: step(m.from),
      to: m.user ? [{ kind: "user" }] : m.to?.map(step) ?? [step()],
      text: clip(m.text),
      ...detailOf({ ...m, context: m.context && clip(m.context) }),
      ...(on !== undefined ? { waitingOn: party(on), waits: m.from! } : {}),
      ...(m.answer ? { answer: { t: at(m.answer.ts), by: m.answer.by !== undefined ? step(m.answer.by) : party(answeredBy(m.answer)), text: clip(m.answer.text) } } : {}),
      ...(m.question && !m.open && !m.answer ? { closed: true } : {}),
    } satisfies MapMessage;
  });
}

/** 현재 계획에서 오간 말과 역할에 물은 질문을 보낸 순서로. 지운 질문은 넣지 않는다. */
export function messagesOf(state: GraphState, nodes: readonly MapNode[], patches: readonly MapPatch[], at: (ts: string) => number): MapMessage[] {
  const out = talkOf(state, at);
  for (const n of nodes) {
    const spec = state.graph?.nodes[n.id];
    if (!spec?.askedBy || n.phase === "removed") continue;
    const last = n.segments.at(-1);
    const answered = (n.phase === "done" || n.phase === "failed") && n.summary !== undefined;
    const holder = [...state.nodes].find(([, ns]) => ns.status === "claimed" && ns.claimedBy === spec.askedBy)?.[0];
    const to: MapParty = spec.role ? { kind: "agent", name: spec.role } : { kind: "lead" };
    out.push({
      id: spec.questionId ?? n.id,
      t: patches[n.origin - 1]?.t ?? 0,
      from: named(spec.askedBy, holder),
      to: [to],
      text: questionText(spec),
      ...(answered ? { answer: { t: last?.end ?? 0, by: named(last?.by), text: n.summary! } } : { waitingOn: to }),
      ...(!answered && spec.askWaits && holder ? { waits: holder } : {}),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}
