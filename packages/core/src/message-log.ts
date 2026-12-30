import type { QuestionDetail, ReplyVia, TimedEvent } from "./events.js";
import { activeToken, type NodeState } from "./node-state.js";

/**
 * 에이전트끼리 주고받은 말의 상태. 이벤트(message, answer, defer, hand-back, seen)를 재생해 만든다. 보내고 읽는 규칙은 talk.ts.
 *
 * 주소는 작업(노드) id다: 에이전트는 자기가 쥔 배정으로만 말하고 듣는다. 헤드리스 러너는 배정 대신 도는 실행의 token으로 한다 (activeToken). from, to가 없으면 리드.
 * 질문의 답을 기다리는 쪽과 답할 쪽은 그때의 배정(token)으로 못박는다. 그래서 다음은 기록 없이 상태에서 나온다:
 * - 답할 배정이 끝나면(또는 처음부터 없으면) 질문은 리드에게 넘어간다 (forLead).
 * - 나중에 답하겠다는 말(promise)은 답이 아니다. 질문이 열려 있으므로 약속한 배정이 답하지 않고 끝나도 위와 같이 리드에게 간다.
 * - 물어본 배정이 끝나면 질문도 닫힌다. 답을 받을 때까지 작업을 돌려놓은 질문(handedBack)만 배정 없이 남는다.
 * - 헤드리스 실행은 msh done을 부르지 않아 막아 세울 수 없다. 읽지 않은 말을 남기고 성공하면 그 말은 리드에게 넘어간다 (missedBy).
 */
export interface Message extends QuestionDetail {
  id: string;
  ts: string;
  /** 보낸 작업. 없으면 리드. */
  from?: string;
  fromToken?: string;
  /** 받는 작업들. 없으면 리드. */
  to?: string[];
  /** 사용자가 정할 일이라 리드가 사용자에게 물어야 하는 질문. */
  user?: true;
  question: boolean;
  text: string;
  /** via: 사용자가 그 화면에서 직접 답했다. */
  answer?: { text: string; by?: string; via?: ReplyVia; ts: string; index: number };
  /** 답할 배정이 나중에 답하겠다고 하며 한 말. */
  promise?: { text: string; by: string };
  /** 아직 답이 필요한 질문. */
  open: boolean;
  /** 리드가 읽거나 답할 것. */
  forLead: boolean;
  /** 답이 올 때까지 이 작업을 아무에게도 다시 맡기지 않는다. */
  handedBack?: true;
  /** 질문에 답할 배정. */
  toToken?: string;
  /** 이 말을 읽지 않고 끝난 헤드리스 작업들. */
  missedBy?: string[];
  /** 보낸 때와, 리드의 몫이 된 때의 이벤트 위치. */
  index: number;
  leadIndex?: number;
  /** 이 말(내가 물은 것이면 그 답이나 약속)을 읽은 배정. */
  seen: Set<string>;
  /** 끝내려 할 때 이 질문에 답하지 않았다고 들은 배정. */
  reminded: Set<string>;
}

export const detailOf = ({ context, options, recommended }: QuestionDetail): QuestionDetail => ({
  ...(context ? { context } : {}),
  ...(options?.length ? { options } : {}),
  ...(recommended !== undefined ? { recommended } : {}),
});

type Nodes = ReadonlyMap<string, NodeState>;

const holds = (nodes: Nodes, id: string | undefined, token: string | undefined) =>
  id !== undefined && token !== undefined && activeToken(nodes.get(id)) === token;

/** 작업을 하는 에이전트(클라이언트 서브에이전트, 멤버, 헤드리스 실행). 리드가 직접 쥔 노드는 리드에게 말하면 된다. */
export const isWorker = (ns: NodeState | undefined): boolean =>
  ns?.status === "claimed" ? ns.claimClient !== undefined || ns.claimedBy !== undefined : activeToken(ns) !== undefined;

export class MessageLog {
  messages: Message[] = [];
  /** 노드마다 도는 헤드리스 실행의 token. */
  private readonly runs = new Map<string, string>();
  /** 배정이나 헤드리스 실행(token)이 시작된 이벤트 위치. */
  readonly claimedAt = new Map<string, number>();
  /** 지금까지 쓴 번호. 계획을 바꿔도 이어 간다: 지난 계획의 질문에 늦게 온 답이 새 질문에 붙지 않게. */
  count = 0;

  /** 노드 상태에 이벤트를 적용한 뒤에 부른다. */
  observe(e: TimedEvent, index: number, nodes: Nodes): void {
    switch (e.type) {
      case "plan":
        this.messages = [];
        this.claimedAt.clear();
        this.runs.clear();
        return;
      case "claim":
        if (holds(nodes, e.id, e.token)) this.claimedAt.set(e.token, index);
        break;
      case "start":
        if (!holds(nodes, e.id, e.token)) break;
        this.claimedAt.set(e.token!, index);
        this.runs.set(e.id, e.token!);
        break;
      case "finish": {
        const token = this.runs.get(e.id);
        if (token === undefined || nodes.get(e.id)?.status === "running") break;
        this.runs.delete(e.id);
        // 실패했거나 다시 대기하면 다음 시도가 프롬프트로 받는다 (talk.ts briefing).
        if (nodes.get(e.id)?.status !== "succeeded") break;
        for (const m of this.messages) {
          if (m.question || !m.to?.includes(e.id) || m.index < this.claimedAt.get(token)! || m.seen.has(token)) continue;
          Object.assign(m, { forLead: true, leadIndex: index, missedBy: [...(m.missedBy ?? []), e.id] });
        }
        break;
      }
      case "message": {
        this.count++;
        const asked = e.question && e.to?.length === 1 ? nodes.get(e.to[0]!) : undefined;
        const toToken = isWorker(asked) ? activeToken(asked) : undefined;
        const forLead = !e.to || (e.question === true && toToken === undefined);
        this.messages.push({
          id: e.message, ts: e.ts, index, text: e.text, question: e.question === true, open: e.question === true, forLead, seen: new Set(), reminded: new Set(),
          ...(e.from !== undefined ? { from: e.from, fromToken: e.token } : {}),
          ...(e.to ? { to: e.to } : {}),
          ...(e.user ? { user: true } : {}),
          ...detailOf(e),
          ...(toToken !== undefined ? { toToken } : {}),
          ...(forLead ? { leadIndex: index } : {}),
        });
        break;
      }
      case "answer": {
        const m = this.find(e.message);
        if (!m?.open) break;
        // 약속을 읽은 것은 답을 읽은 것이 아니다.
        m.seen.delete(m.fromToken!);
        Object.assign(m, { open: false, answer: { text: e.text, ts: e.ts, index, ...(e.by !== undefined ? { by: e.by } : {}), ...(e.via ? { via: e.via } : {}) } });
        break;
      }
      case "defer": {
        const m = this.find(e.message);
        if (!m?.open || m.toToken !== e.token || !holds(nodes, m.to![0], e.token)) break;
        m.seen.delete(m.fromToken!);
        m.seen.add(e.token);
        m.promise = { text: e.text, by: m.to![0]! };
        break;
      }
      case "hand-back": {
        const m = this.find(e.message);
        if (m?.open && m.fromToken === e.token) m.handedBack = true;
        break;
      }
      case "seen":
        for (const id of e.messages) {
          const m = this.find(id);
          m?.seen.add(e.token);
          if (e.ending) m?.reminded.add(e.token);
        }
        break;
      default:
        break;
    }
    const rerun = e.type === "patch" ? new Set(e.force) : undefined;
    for (const m of this.messages) {
      if (!m.open) continue;
      if (!holds(nodes, m.from, m.fromToken) && !(m.handedBack && !rerun?.has(m.from!) && waiting(nodes.get(m.from!)))) {
        m.open = false;
      } else if (!m.forLead && !holds(nodes, m.to![0], m.toToken)) {
        Object.assign(m, { forLead: true, leadIndex: index });
      }
    }
  }

  private find(id: string): Message | undefined {
    return this.messages.find((m) => m.id === id);
  }
}

/** 돌려놓은 작업이 아직 다시 시작되지 않았는가. */
const waiting = (ns: NodeState | undefined) => ns?.status === "ready" || ns?.status === "pending" || ns?.handedBack === true;

/** 돌려놓고 답을 기다리는 작업인가. 답이 올 때까지 맡기지 않는다. */
export function awaitsAnswer(state: { messages: readonly Message[] }, id: string): boolean {
  return state.messages.some((m) => m.open && m.handedBack && m.from === id);
}
