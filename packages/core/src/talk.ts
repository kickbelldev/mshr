import { Refusal, transition } from "./assign.js";
import { mshCommand } from "./commands.js";
import type { QuestionDetail, ReplyVia } from "./events.js";
import { detailOf, isWorker, type Message } from "./message-log.js";
import { activeToken, deriveState, isTerminal, type GraphState } from "./state.js";
import type { Store } from "./store.js";

/**
 * 에이전트끼리 말하기: 리드 ↔ 서브에이전트(또는 멤버), 서브에이전트끼리.
 * 사용자가 정할 일은 USER에게 묻는다. 리드가 사용자에게 물어 그 답을 전하거나, 사용자가 지도 화면에서 직접 답한다 (user-reply.ts).
 *
 * msh는 일하는 에이전트를 깨울 수 없다. 그래서 받는 쪽은 스스로 msh inbox로 읽고, 읽지 않은 말이 있으면 msh done이 한 번 막는다.
 * 헤드리스 러너의 에이전트도 도는 동안 같은 방법으로 말한다. msh done이 없으므로 읽지 않고 끝낸 말은 리드에게 간다 (message-log.ts).
 */
export const LEAD = "lead";
export const USER = "user";
export const ALL = "all";

/** 이보다 길면 파일로 넘기게 한다 (잘라서 전하면 뜻이 바뀐다). */
const TEXT_LIMIT = 8000;
const OPTIONS_MAX = 6;
const OPTION_LIMIT = 300;

export interface Sender {
  id: string;
  token: string;
}

/** token이 지금 하는 작업. 배정이나 실행이 끝났으면 거절한다. */
function senderOf(state: GraphState, token: string): Sender {
  const id = [...state.nodes].find(([, ns]) => activeToken(ns) === token)?.[0];
  if (!id && [...state.nodes.values()].some((ns) => ns.handedBack && ns.runToken === token)) {
    throw new Refusal("not-yours", "you already put this step back. Nothing was recorded; end your reply now.");
  }
  if (!id) throw new Refusal("not-yours", "you no longer hold this step (it was finished, released or taken over). Nothing was recorded; stop working on it.");
  return { id, token };
}

const workers = (state: GraphState) => [...state.nodes].filter(([, ns]) => isWorker(ns)).map(([id]) => id);

export interface SendOptions extends QuestionDetail {
  /** 보내는 쪽의 배정. 없으면 리드. */
  token?: string;
  question?: boolean;
  /** 질문하면서 작업을 돌려놓는다 (handBack). */
  handBack?: boolean;
}

export interface Sent {
  id: string;
  to: string[];
  /** 지금 답할 쪽이 리드인가 (받는 작업을 아무도 하고 있지 않은 질문도 리드에게 간다). */
  forLead: boolean;
  /** 받는 쪽 중 도는 헤드리스 작업. 읽지 않고 끝나면 이 말은 리드에게 간다. */
  headless: string[];
}

function checkDetail(opts: SendOptions): QuestionDetail {
  const detail = detailOf({ ...opts, context: opts.context?.trim(), options: opts.options?.map((o) => o.trim()) });
  if (!opts.question && Object.keys(detail).length) throw new Error("context and options go with a question");
  const { context, options = [], recommended } = detail;
  if ((context?.length ?? 0) > TEXT_LIMIT) throw new Error(`the context is ${context!.length} characters (limit ${TEXT_LIMIT}). Keep what the answer depends on, and name a file for the rest.`);
  if (options.length > OPTIONS_MAX) throw new Error(`at most ${OPTIONS_MAX} options`);
  if (options.some((o) => !o || o.length > OPTION_LIMIT)) throw new Error(`each option needs 1 to ${OPTION_LIMIT} characters. Explain them in the context`);
  if (recommended !== undefined && !options[recommended]) throw new Error("the recommended option must be one of the options");
  return detail;
}

export function sendMessage(store: Store, target: string, text: string, opts: SendOptions = {}): Sent {
  if (!text.trim()) throw new Error("the message is empty");
  if (text.length > TEXT_LIMIT) throw new Error(`the message is ${text.length} characters (limit ${TEXT_LIMIT}). Write the details to a file in the project and send its path.`);
  const detail = checkDetail(opts);
  return store.withLock(() => {
    const state = deriveState(store.events());
    if (!state.graph) throw new Error("no graph");
    const from = opts.token === undefined ? undefined : senderOf(state, opts.token);
    if (!from && opts.question) throw new Error(`the lead does not wait for answers: use ${mshCommand(`tell ${target}`)}, and the worker replies with a message to you`);
    let to: string[] | undefined;
    if (target === ALL) {
      if (opts.question) throw new Error("ask one step, the lead or the user. To tell everyone something, use tell all");
      to = workers(state).filter((id) => id !== from?.id);
      if (to.length === 0) throw new Error("no other step is being worked on now, so nobody would get this");
    } else if (target === LEAD || target === USER) {
      if (!from) throw new Error(target === USER ? "talk to the user directly" : "you are the lead");
      if (target === USER && !opts.question) throw new Error("only the lead talks to the user: tell the lead");
    } else {
      const ns = state.nodes.get(target);
      if (!ns || state.graph.nodes[target]?.agent === undefined) {
        throw new Error(`no agent step "${target}". Send to ${LEAD}${from ? "" : " (workers only)"}, ${ALL}, or one of: ${workers(state).filter((id) => id !== from?.id).join(", ") || "(no other step is being worked on)"}`);
      }
      if (target === from?.id) throw new Error("that is your own step");
      if (!opts.question && isTerminal(ns.status) && ns.status !== "blocked") {
        throw new Error(`${target} already ended (${ns.status}), so nobody would read this. ${from ? "Tell the lead if its result has to change" : `To have it done again: ${mshCommand(`rerun ${target} --note "..."`)}`}`);
      }
      to = [target];
    }
    const id = `m${state.messageCount + 1}`;
    store.append({
      type: "message", message: id, text,
      ...(from ? { from: from.id, token: from.token } : {}),
      ...(to ? { to } : {}),
      ...(target === USER ? { user: true } : {}),
      ...(opts.question ? { question: true, ...detail } : {}),
    });
    if (opts.handBack) handBack(store, from!.token);
    const m = deriveState(store.events()).messages.find((x) => x.id === id)!;
    return { id, to: to ?? [target], forLead: m.forLead, headless: (to ?? []).filter((n) => state.nodes.get(n)?.status === "running") };
  });
}

/**
 * 답을 기다리는 대신 작업을 돌려놓는다. 답이 오면 다시 맡길 수 있게 되고, 다음 작업자가 질문과 답을 받는다.
 * 리드가 이 에이전트가 끝나야 깨어나는 클라이언트이거나, 사용자의 답이 늦을 때 쓴다.
 */
export function handBack(store: Store, token: string, id?: string): Sender {
  return store.withLock(() => {
    const state = deriveState(store.events());
    const me = senderOf(state, token);
    if (id !== undefined && id !== me.id) throw new Refusal("not-yours", `this claim is for ${me.id}, not ${id}. Nothing was recorded.`);
    const open = state.messages.filter((m) => m.open && m.fromToken === token);
    const end = state.nodes.get(me.id)!.status === "running" ? "end your reply with DONE or FAILED: <reason>" : `end the step with ${mshCommand("done")} or ${mshCommand("fail")}`;
    if (open.length === 0) throw new Error(`${me.id} has no open question. Ask one first, or ${end}`);
    for (const m of open) store.append({ type: "hand-back", message: m.id, token });
    transition(store, { type: "yield", id: me.id, token, reason: "waiting for an answer" });
    return me;
  });
}

/** 질문에 답한다. headless: 물어본 헤드리스 실행이 지금 돌고 있다. token이 없으면 리드(via가 있으면 사용자): 다른 에이전트에게 간 질문에도 대신 답할 수 있다. */
export function answerMessage(store: Store, id: string, text: string, token?: string, via?: ReplyVia): { asker: string; handedBack: boolean; headless?: true } {
  if (!text.trim()) throw new Error("the answer is empty");
  return store.withLock(() => {
    const state = deriveState(store.events());
    const me = token === undefined ? undefined : senderOf(state, token);
    const m = state.messages.find((x) => x.id === id);
    if (!m?.question) throw new Refusal("not-open", `no question ${id} in the current plan`);
    if (!m.open) {
      throw new Refusal("not-open", m.answer ? `${id} was already answered: ${m.answer.text}` : `${id} is closed: ${m.from} is no longer being worked on by the one who asked. Nothing was recorded.`);
    }
    if (me && m.toToken !== me.token) throw new Refusal("not-yours", `${id} was not asked to you. Nothing was recorded.`);
    store.append({ type: "answer", message: id, text, ...(me ? { by: me.id } : {}), ...(via ? { via } : {}) });
    const headless = activeToken(state.nodes.get(m.from!)) === m.fromToken && state.nodes.get(m.from!)!.status === "running";
    return { asker: m.from!, handedBack: m.handedBack === true, ...(headless ? { headless } : {}) };
  });
}

/** 에이전트가 받은 말 하나. 토큰은 싣지 않는다. */
export interface InboxItem {
  id: string;
  kind: "question" | "answer" | "message";
  from: string;
  text: string;
  /** answer: 내가 물었던 말. */
  asked?: string;
}

function unread(state: GraphState, me: Sender): InboxItem[] {
  const since = state.claimedAt.get(me.token) ?? 0;
  return state.messages.flatMap((m): InboxItem[] => {
    if (m.fromToken === me.token) {
      return m.answer && !m.seen.has(me.token) ? [{ id: m.id, kind: "answer", from: answeredBy(m.answer), text: m.answer.text, asked: m.text }] : [];
    }
    if (!m.to?.includes(me.id) || m.index < since || m.seen.has(me.token)) return [];
    if (m.question && !(m.open && m.toToken === me.token)) return [];
    return [{ id: m.id, kind: m.question ? "question" : "message", from: m.from ?? LEAD, text: m.text }];
  });
}

export interface Inbox {
  id: string;
  items: InboxItem[];
  /** 읽었지만 아직 답하지 않은, 나에게 온 질문. */
  unanswered: InboxItem[];
  /** 답을 기다리는 내 질문. */
  waitingFor: { id: string; on: string }[];
  /** 지금 다른 에이전트가 하고 있는 작업. */
  working: { id: string; title?: string }[];
}

/** 읽지 않은 말을 꺼내고 읽은 것으로 적는다. 잠금 안에서도 부를 수 있다. */
export function readInbox(store: Store, token: string): Inbox {
  return store.withLock(() => {
    const state = deriveState(store.events());
    const me = senderOf(state, token);
    const items = unread(state, me);
    if (items.length) store.append({ type: "seen", messages: items.map((i) => i.id), token });
    const fresh = new Set(items.map((i) => i.id));
    return {
      id: me.id, items,
      unanswered: state.messages.filter((m) => m.open && m.toToken === token && !fresh.has(m.id)).map((m) => ({ id: m.id, kind: "question", from: m.from!, text: m.text })),
      waitingFor: state.messages.filter((m) => m.open && m.fromToken === token).map((m) => ({ id: m.id, on: waitsOn(m) })),
      working: workers(state).filter((id) => id !== me.id).map((id) => {
        const title = state.graph!.nodes[id]!.title;
        return { id, ...(title ? { title } : {}) };
      }),
    };
  });
}

/** 읽을 말이 있거나, 더 기다릴 답이 없는가. 기다리는 동안 잠금과 기록 없이 본다. */
export function inboxReady(state: GraphState, token: string): boolean {
  const me = senderOf(state, token);
  return unread(state, me).length > 0 || !state.messages.some((m) => m.open && m.fromToken === token);
}

/** 이 질문에 답한 쪽. */
export const answeredBy = (a: NonNullable<Message["answer"]>): string => a.by ?? (a.via ? USER : LEAD);

/** 이 질문에 지금 답할 쪽. */
export function waitsOn(m: Message): string {
  return m.user ? USER : m.forLead ? LEAD : m.to![0]!;
}

/** 작업을 새로 맡는 쪽에게 전할 것: 시작하기 전에 이 작업에 온 말과, 앞선 작업자가 묻고 받은 답. */
export function briefing(state: GraphState, id: string): string[] {
  return state.messages.flatMap((m) => {
    if (m.from === id && m.answer) return [`An earlier worker on this step asked: ${m.text}\nAnswer from ${m.answer.by ?? `the ${answeredBy(m.answer)}`}: ${m.answer.text}`];
    if (!m.question && m.to?.includes(id)) return [`From ${m.from ?? `the ${LEAD}`}: ${m.text}`];
    return [];
  });
}

/** 리드가 볼 말. 토큰 없이, 질문이면 답을 기록하는 명령과 함께. */
export interface LeadMessage extends QuestionDetail {
  id: string;
  from: string;
  question: boolean;
  text: string;
  /** 사용자가 정할 일이다. */
  user?: true;
  /** 원래 물은 작업 (그 작업을 하는 에이전트가 없어 리드에게 왔다). */
  to?: string;
  /** 답이 올 때까지 이 작업은 멈춰 있고 작업자도 없다. */
  handedBack?: true;
  answer?: string;
  /** 이 말을 읽지 않고 끝난 작업들. from이 리드면 내가 보낸 말이다. */
  missedBy?: string[];
}

/** 답을 기다리는 질문 전부와, since 이후에 온 말. */
export function leadMessages(state: GraphState, since = Infinity, graph?: string): LeadMessage[] {
  return state.messages
    .filter((m) => m.forLead && (m.question ? m.open : m.index >= since))
    .map((m) => ({
      id: m.id, from: m.from ?? LEAD, question: m.question, text: m.text,
      ...(m.user ? { user: true } : {}),
      ...detailOf(m),
      ...(m.to && m.question ? { to: m.to[0]! } : {}),
      ...(m.missedBy ? { missedBy: m.missedBy } : {}),
      ...(m.handedBack ? { handedBack: true } : {}),
      ...(m.question ? { answer: mshCommand(`answer ${m.id} "..."`, graph) } : {}),
    }));
}
