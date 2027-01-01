import type { MapData, MapMessage, MapNode } from "@mshr/core";
import { type ComponentChildren, createContext } from "preact";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MapReply } from "../src/contract.js";
import { involves } from "./crew.js";
import { askNews, forUser, oneLine, partyName, phaseIn, summaryLine, type Controls, type Reveal, type ReplyResult } from "./format.js";
import { plainText } from "../src/markdown.js";
import { Figures, Markdown } from "./markdown.js";
import { Icon, Kind, StatusIcon } from "./icons.js";
import { say } from "./words.js";

/**
 * 사용자가 화면에서 답하는 칸: 에이전트의 질문(AnswerBox)과 승인 물음(ApprovalBox).
 * 답은 물음의 id(질문 번호, ask)에 묶인다. 갱신으로 물음이 바뀌면 칸도 새로 생겨, 읽지 않은 물음에 답이 가지 않는다.
 */
interface Replies {
  onReply?: Controls["onReply"];
  /** 물음마다 쓰던 글. 상세를 열거나 보기를 옮겨도 남는다. */
  drafts: Map<string, string>;
  note?: ReplyResult;
  setNote: (note?: ReplyResult) => void;
}
const Context = createContext<Replies>({ drafts: new Map(), setNote: () => {} });
export const useReplies = () => useContext(Context);

export function RepliesProvider({ onReply, children }: { onReply: Controls["onReply"]; children: ComponentChildren }) {
  const [drafts] = useState(() => new Map<string, string>());
  const [note, setNote] = useState<ReplyResult>();
  return <Context.Provider value={{ onReply, drafts, note, setNote }}>{children}</Context.Provider>;
}

const approvals = (data: MapData) => data.nodes.filter((n) => n.ask && phaseIn(n) === "user");
const asker = (m: MapMessage) => (m.from.kind === "agent" ? m.from.node : undefined);
export const waitingForUser = (data: MapData, id: string) =>
  approvals(data).some((n) => n.id === id) || (data.messages ?? []).some((m) => forUser(m) && asker(m) === id);

/** 마지막으로 보낸 답의 결과. 보낸 물음은 곧 사라지므로 보기와 상관없이 보이는 곳에 둔다. */
export function ReplyNote() {
  const { note, setNote } = useReplies();
  return note ? <p class={`mm-reply-note${note.ok ? "" : " bad"}`} role="status">
    <span>{note.note}</span>
    <button type="button" class="mm-link" onClick={() => setNote()}>{say("Dismiss")}</button>
  </p> : null;
}

/** 사용자의 답을 기다리는 것을 한곳에. 답할 칸과 판단에 필요한 맥락을 함께 둔다. */
export function ForYou({ data, onOpen, focus }: { data: MapData; onOpen: (id: string) => void; focus: Reveal | null }) {
  const list = useRef<HTMLElement>(null);
  const asked = (data.messages ?? []).filter(forUser);
  const waiting = approvals(data);
  useLayoutEffect(() => {
    if (!focus) return;
    const item = list.current?.querySelector(`[data-for="${CSS.escape(focus.id)}"]`);
    item?.scrollIntoView({ block: "nearest" });
    item?.querySelector<HTMLElement>("textarea")?.focus({ preventScroll: true });
  }, [focus]);
  if (!asked.length && !waiting.length) return null;
  const who = (node: MapNode | undefined, name: string) => node
    ? <button type="button" class="mm-party" onClick={() => onOpen(node.id)}><Kind node={node} /><span>{name}</span></button>
    : <span class="mm-party">{name}</span>;
  return (
    <section class="mm-for-you p-user" aria-label={say("For you")} ref={list}>
      <h2>{say("For you")} <span class="mm-count">{asked.length + waiting.length}</span></h2>
      {asked.map((m) => (
        <article key={m.id} data-for={asker(m)}>
          <div class="mm-message-head">{who(data.nodes.find((n) => n.id === asker(m)), partyName(m.from, data))}</div>
          <Markdown class="mm-question" text={m.text} />
          {m.context && <Markdown class="mm-context" text={m.context} />}
          <AnswerBox message={m} data={data} onOpen={onOpen} />
        </article>
      ))}
      {waiting.map((n) => (
        <article key={n.ask} data-for={n.id}>
          <div class="mm-message-head">{who(n, n.title ?? say("Approval"))}</div>
          <Markdown class="mm-question" text={n.text} />
          <ApprovalBox node={n} data={data} onOpen={onOpen} />
        </article>
      ))}
    </section>
  );
}

/** 물음에 쓰던 것 하나. */
function useDraft(key: string) {
  const { drafts } = useReplies();
  const [value, setValue] = useState(drafts.get(key) ?? "");
  return [value, (next: string) => { drafts.set(key, next); setValue(next); }] as const;
}

function useSend(key: string) {
  const { onReply, drafts, setNote } = useReplies();
  const [text, write] = useDraft(key);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const send = async (reply: MapReply) => {
    if (sending) return;
    setSending(true);
    setError(undefined);
    const result = await onReply!(reply);
    setSending(false);
    if (!result.ok && !result.closed) return setError(result.note);
    drafts.delete(key);
    setNote(result);
  };
  return { text, write, sending, error, send };
}

const RECENT = 3;

/** 질문한 작업이 무엇을 하던 중인지: mshr가 아는 것만으로 채운다. 에이전트가 맥락을 적지 않았어도 볼 것이 있다. */
function StepContext({ node, message, data, onOpen }: { node: MapNode; message: MapMessage; data: MapData; onOpen: (id: string) => void }) {
  const earlier = (data.messages ?? []).filter((m) => m.id !== message.id && involves(m, node.id)).slice(-RECENT);
  return (
    <details class="mm-step-context" open={!message.context}>
      <summary>{say("What it is working on")}</summary>
      <h3>{say("Task")}</h3>
      <p class="mm-clamp">{plainText(node.text)}</p>
      <Results node={node} data={data} onOpen={onOpen} />
      {earlier.length > 0 && <>
        <h3>{say("Recent messages")}</h3>
        {earlier.map((m) => (
          <div key={m.id} class="mm-said">
            <b>{partyName(m.from, data)}</b><Markdown text={m.text} />
            {m.answer && <><b>{partyName(m.answer.by, data)}</b><Markdown text={m.answer.text} /></>}
          </div>
        ))}
      </>}
    </details>
  );
}

/** 이 작업이 바탕으로 삼은 앞 작업의 결과. */
function Results({ node, data, onOpen }: { node: MapNode; data: MapData; onOpen: (id: string) => void }) {
  const before = useMemo(() => node.needs.flatMap((id) => data.nodes.find((n) => n.id === id && n.status !== "removed") ?? []), [data, node]);
  if (!before.length) return null;
  return (
    <>
      <h3>{say("Results it builds on")}</h3>
      {before.map((n) => (
        <button key={n.id} type="button" class="mm-detail-link" onClick={() => onOpen(n.id)}>
          <StatusIcon node={n} />
          <span class="mm-row-text"><strong>{n.title ?? n.id}</strong>{n.summary && <span class="mm-muted">{summaryLine(n)}</span>}</span>
        </button>
      ))}
    </>
  );
}

/** 선택지를 고르면 답장 칸에 들어갈 글. 서식을 빼도 서로 구분될 때만 뺀다. */
export function picksOf(options: string[]): string[] {
  const plain = options.map(oneLine);
  return new Set(plain).size === options.length && plain.every(Boolean) ? plain : options;
}

/** 고를 안들. 에이전트의 질문과 승인 물음이 같은 모양으로 보인다. */
function Options({ label, texts, recommended, picked, onPick }: { label: string; texts: string[]; recommended: number; picked: (i: number) => boolean; onPick: (i: number) => void }) {
  return (
    <div class="mm-options" role="group" aria-label={label}>
      {texts.map((text, i) => (
        <div key={text} class="mm-option">
          <Figures text={text} />
          <button type="button" aria-pressed={picked(i)} onClick={() => onPick(i)}>
            <Markdown text={text} label />{i === recommended && <small><Icon name="star" size={12} />{say("Recommended")}</small>}
          </button>
        </div>
      ))}
    </div>
  );
}

export function AnswerBox({ message: m, data, onOpen }: { message: MapMessage; data: MapData; onOpen: (id: string) => void }) {
  const { text, write, sending, error, send } = useSend(m.id);
  const box = useRef<HTMLTextAreaElement>(null);
  const node = data.nodes.find((n) => n.id === asker(m));
  const picks = useMemo(() => picksOf(m.options ?? []), [m]);
  const submit = () => { if (text.trim()) void send({ kind: "answer", message: m.id, text }); };
  return (
    <form class="mm-reply" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {m.options && <Options label={say("Suggested answers")} texts={m.options} recommended={m.recommended ?? -1}
        picked={(i) => text === picks[i]} onPick={(i) => { write(picks[i]!); box.current?.focus(); }} />}
      {node && <StepContext node={node} message={m} data={data} onOpen={onOpen} />}
      <Text box={box} value={text} onInput={write} onSubmit={submit} placeholder={say("Answer, or ask something back")} />
      <div class="mm-reply-actions">
        {error && <p class="mm-reply-error" role="alert">{error}</p>}
        <button type="submit" class="mm-btn primary" disabled={sending || !text.trim()}>{sending ? say("Sending…") : say("Send")}</button>
      </div>
    </form>
  );
}

export function ApprovalBox({ node: n, data, onOpen }: { node: MapNode; data: MapData; onOpen: (id: string) => void }) {
  const { text, write, sending, error, send } = useSend(n.ask!);
  const [missing, setMissing] = useState(false);
  // 고른 안은 쓰는 글과 따로 둔다: 뒤의 작업이 읽는 값이라 글에 섞이면 안 된다.
  const [choice, choose] = useDraft(`${n.ask!}/choice`);
  const { options } = n;
  const box = useRef<HTMLTextAreaElement>(null);
  const answer = (kind: "approve" | "reject") => {
    // 거절한 이유는 다시 할 작업에 그대로 전해진다.
    if (kind === "reject" && !text.trim()) {
      setMissing(true);
      return box.current?.focus();
    }
    void send({ kind, node: n.id, ask: n.ask!, text, ...(kind === "approve" && options ? { choice } : {}) });
  };
  return (
    <form class="mm-reply" onSubmit={(e) => e.preventDefault()}>
      {askNews(n).map((line) => <p key={line} class="mm-context">{line}</p>)}
      <Results node={n} data={data} onOpen={onOpen} />
      {options && <Options label={say("Choose one")} texts={options.map((option) => option.text)} recommended={options.findIndex((option) => option.value === n.recommend)}
        picked={(i) => options[i]!.value === choice} onPick={(i) => choose(options[i]!.value)} />}
      <Text box={box} value={text} onInput={(value) => { setMissing(false); write(value); }} placeholder={say("Comment")} />
      <div class="mm-reply-actions">
        {(error || missing) && <p class="mm-reply-error" role="alert">{error ?? say("Say what should change, then reject.")}</p>}
        <button type="button" class="mm-btn" disabled={sending} onClick={() => answer("reject")}>{say("Reject")}</button>
        <button type="button" class="mm-btn primary" disabled={sending || (!!options && !choice)} onClick={() => answer("approve")}>{sending ? say("Sending…") : say("Approve")}</button>
      </div>
    </form>
  );
}

function Text({ box, value, onInput, onSubmit, placeholder }: {
  box: { current: HTMLTextAreaElement | null }; value: string; onInput: (value: string) => void; onSubmit?: () => void; placeholder: string;
}) {
  return (
    <textarea ref={box} rows={2} maxLength={8000} value={value} placeholder={placeholder} aria-label={placeholder}
      onInput={(e) => onInput(e.currentTarget.value)}
      onKeyDown={(e) => {
        // 한글 조합 중의 Enter는 글자를 정하는 키다.
        if (onSubmit && e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
          e.preventDefault();
          onSubmit();
        }
        e.stopPropagation();
      }} />
  );
}
