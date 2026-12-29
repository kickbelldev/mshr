import type { MapData, MapMessage, MapParty } from "@mshr/core";
import { type ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { agentName, forUser, partyName, phaseClass, phaseIn, shortStatus, took, type Task } from "./format.js";
import { Kind, StatusIcon } from "./icons.js";
import { Markdown } from "./markdown.js";
import { AnswerBox, useReplies } from "./reply.js";
import { tickLabel } from "./timeline.js";
import { say } from "./words.js";

type Props = { data: MapData; onOpen: (id: string) => void };

/** 먼저 볼 순서: 사용자가 답할 질문, 다른 답을 기다리는 질문, 나머지. */
const urgency = (m?: MapMessage) => (!m?.waitingOn ? 0 : forUser(m) ? 2 : 1);

/** 지금 작업을 쥔 에이전트. 답을 기다리는 쪽이 먼저, 그다음은 오래 걸린 순서. */
const crewOf = (data: MapData) => (data.nodes as Task[])
  .filter((n) => n.kind === "agent" && (phaseIn(n) === "working" || n.asking))
  .sort((a, b) => urgency(b.asking?.message) - urgency(a.asking?.message) || (a.segments.at(-1)?.start ?? 0) - (b.segments.at(-1)?.start ?? 0));

/** 에이전트가 일하는 실행인지. 잠시 아무도 일하지 않아도 자리를 지켜 그래프 폭이 바뀌지 않게 한다. */
export const hasCrew = (data: MapData) => !!data.messages?.length
  || (data.pace !== "stop" && data.nodes.some((n) => n.kind === "agent" && phaseIn(n) !== "removed"
    && n.segments.some((s) => s.kind === "work" || s.kind === "run")));

/** 그래프 옆에 늘 보이는 현황: 누가 무엇을 하는지와 서로 주고받은 말. */
export function Crew({ data, onOpen, children }: Props & { children?: ComponentChildren }) {
  const crew = crewOf(data);
  return (
    <aside class="mm-crew" aria-label={say("Agents")}>
      {children}
      <section>
        <h2>{say("Agents")} <span class="mm-count">{crew.length}</span></h2>
        {crew.length === 0 && <p class="mm-muted mm-crew-none">{say("No agent is working right now.")}</p>}
        {crew.map((n) => {
          const name = agentName(n);
          return (
            <button key={n.id} type="button" data-row={n.id} class={`mm-row ${phaseClass(n)}`} onClick={() => onOpen(n.id)}>
              <StatusIcon node={n} />
              <span class="mm-row-text">
                <strong>{n.title ?? n.id}</strong>
                <span class="mm-row-meta">
                  <Kind node={n} />
                  <span class={n.asking ? "mm-asking" : ""}>{[name, (n.asking || !name) && shortStatus(n)].filter(Boolean).join(" · ")}</span>
                </span>
              </span>
              <span class="mm-time">{took(n, data.duration)}</span>
            </button>
          );
        })}
      </section>
      <Messages data={data} onOpen={onOpen} />
    </aside>
  );
}

/** recent: 처음에 보일 수. 답이 없는 질문은 이보다 많아도 모두 보인다. */
export function Messages({ data, onOpen, recent = 4 }: Props & { recent?: number }) {
  const [all, setAll] = useState(false);
  const { onReply } = useReplies();
  // 사용자가 답할 질문은 화면에서 답할 수 있으면 ForYou가 맨 위에 따로 보인다.
  const messages = (data.messages ?? []).filter((m) => !(onReply && forUser(m)));
  if (!messages.length) return null;
  const sorted = [...messages].reverse().sort((a, b) => urgency(b) - urgency(a));
  const shown = all ? sorted : sorted.filter((m, i) => m.waitingOn || i < recent);
  return (
    <section class="mm-messages">
      <h2>{say("Messages")} <span class="mm-count">{messages.length}</span></h2>
      <MessageList messages={shown} data={data} onOpen={onOpen} />
      {(all || shown.length < sorted.length) && <button class="mm-more" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? say("Show less") : say("+{n} more", { n: sorted.length - shown.length })}
      </button>}
    </section>
  );
}

const nodeOf = (p: MapParty) => (p.kind === "agent" ? p.node : undefined);
export const involves = (m: MapMessage, id: string) => [m.from, ...m.to, ...(m.answer ? [m.answer.by] : [])].some((p) => nodeOf(p) === id);

export function MessageList({ messages, data, onOpen }: Props & { messages: MapMessage[] }) {
  const { onReply } = useReplies();
  const party = (p: MapParty) => {
    const node = data.nodes.find((n) => n.id === nodeOf(p));
    const name = partyName(p, data);
    return node ? <button type="button" class="mm-party" onClick={() => onOpen(node.id)}><Kind node={node} /><span>{name}</span></button>
      : <span class="mm-party">{name}</span>;
  };
  const when = (t: number) => data.pace === "stop" ? tickLabel(t) : say("{time} ago", { time: tickLabel(Math.max(0, data.duration - t)) });
  return (
    <ol class="mm-message-list">
      {messages.map((m) => (
        <li key={m.id} class={m.waitingOn ? "open" : ""}>
          <div class="mm-message-head">
            {party(m.from)}<span aria-label={say("to")}>→</span>{m.to.length > 2
              ? <span class="mm-party" title={m.to.map((p) => partyName(p, data)).join(", ")}>{say("{n} agents", { n: m.to.length })}</span> : m.to.map(party)}
            <span class="mm-time">{when(m.t)}</span>
          </div>
          <Markdown class="mm-text" text={m.text} />
          {m.context && <Markdown class="mm-context" text={m.context} />}
          {m.answer && <div class="mm-answer">
            {!m.to.some((p) => nodeOf(p) === nodeOf(m.answer!.by) && p.kind === m.answer!.by.kind) && <div class="mm-message-head">{party(m.answer.by)}</div>}
            <Markdown text={m.answer.text} />
          </div>}
          {m.waitingOn && onReply && forUser(m) ? <AnswerBox message={m} data={data} onOpen={onOpen} /> : m.waitingOn && <p class="mm-asking">{forUser(m) ? say("Reply to the lead in your chat") : say("Waiting for {name}", { name: partyName(m.waitingOn, data) })}</p>}
          {m.closed && <p class="mm-muted">{say("Closed without an answer")}</p>}
        </li>
      ))}
    </ol>
  );
}
