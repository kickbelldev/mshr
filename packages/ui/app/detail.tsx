import type { MapData, MapNode } from "@mshr/core";
import { descendants } from "@mshr/core/phase";
import { useMemo, useRef } from "preact/hooks";
import { description, executor, kindLabel, memberRoute, phaseClass, phaseIn, runnerLabel, secs, segTone, shortStatus, showTaskId, skillsLabel, statusLabel, type Paths, useCompact } from "./format.js";
import { involves, MessageList } from "./crew.js";
import { Markdown } from "./markdown.js";
import { ApprovalBox, useReplies } from "./reply.js";
import { Icon, Kind, StatusIcon } from "./icons.js";

type Props = {
  node: MapNode; visibleNodes: MapNode[]; data: MapData; paths: Paths; onClose: () => void; onSelect: (id: string) => void;
};

export function Detail(props: Props) {
  const { node, onClose, paths } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const compact = useCompact();
  if (!compact) return <aside class="mm-detail"><Contents {...props} /></aside>;
  return (
    <>
      <aside class="mm-dock mm-card">
        <button class="mm-preview" aria-haspopup="dialog" title="Details (Alt + Enter)" aria-keyshortcuts="Alt+Enter" onClick={() => dialog.current?.showModal()}>
          <StatusIcon node={node} />
          <span class="mm-row-text" aria-live="polite">
            <strong>{node.title ?? node.id}</strong>
            <span class="mm-row-meta"><Kind node={node} /><span>{description(node, paths)}</span></span>
          </span>
          <span class="mm-link">Details</span>
        </button>
        <Close onClose={onClose} />
      </aside>
      <dialog class="mm-card mm-detail" ref={dialog} aria-label="Task details">
        <Contents {...props} onClose={() => dialog.current?.close()} />
      </dialog>
    </>
  );
}

/** 에이전트와 사용자의 글은 서식으로, 명령과 그 출력은 글자 그대로. */
function Written({ node, text, class: name = "" }: { node: MapNode; text: string; class?: string }) {
  return node.kind === "run" ? <pre class={name}>{text}</pre> : <Markdown class={name} text={text} />;
}

function Close({ onClose }: { onClose: () => void }) {
  return <button class="mm-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>;
}

function Contents({ node: n, visibleNodes, data, paths, onClose, onSelect }: Props) {
  const phase = phaseIn(n);
  const worker = executor(n);
  const route = phase === "member" ? undefined : memberRoute(n);
  const runner = runnerLabel(n);
  const command = n.runner ? data.runners?.[n.runner] : undefined;
  const roots = paths.get(n.id);
  const affected = data.nodes.filter((other) => paths.get(other.id)?.has(n.id));
  const downstream = useMemo(() => {
    const live = data.nodes.filter((node) => phaseIn(node) !== "removed");
    const nodes = Object.fromEntries(live.map((node) => [node.id, node]));
    const affectedIds = descendants({ nodes }, [n.id]);
    return live.filter((node) => node.id !== n.id && affectedIds.has(node.id));
  }, [data.nodes, n.id]);
  const prerequisites = new Set(n.needs);
  const directNeeds = (other: MapNode) => prerequisites.has(other.id);
  const directDependent = (other: MapNode) => other.needs.includes(n.id);
  const needs = visibleNodes.filter((other) => directNeeds(other) && !roots?.has(other.id));
  const dependents = visibleNodes.filter((other) => directDependent(other) && !paths.get(other.id)?.has(n.id));
  const heading = useRef<HTMLHeadingElement>(null);
  const follow = (id: string) => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".mm-detail")?.scrollTo(0, 0);
    onSelect(id);
  };
  const links = (label: "Needs" | "Needed by" | "Blocked by" | "Blocks" | "Reevaluated", nodes: MapNode[], detail?: (other: MapNode) => string) => nodes.length > 0 && (
    <div class={label === "Needs" || label === "Needed by" ? "mm-dependencies" : "mm-links"}>
      <h3>{label} · {nodes.length}</h3>
      {nodes.map((other) => (
        <button type="button" class="mm-detail-link" key={other.id} onClick={() => follow(other.id)}>
          <StatusIcon node={other} />
          <span class="mm-row-text"><span>{other.title ?? other.id}</span>{detail && <small class="mm-muted">{detail(other)}</small>}</span>
          <Icon name="next" />
        </button>
      ))}
    </div>
  );
  const { onReply } = useReplies();
  const messages = (data.messages ?? []).filter((m) => involves(m, n.id));
  return (
    <>
      <div class="mm-card-head">
        <h2 ref={heading} tabIndex={-1}>{n.title ?? n.id}</h2>
        <Close onClose={onClose} />
      </div>
      {showTaskId(n) && <p class="mm-mono mm-muted">{n.id}</p>}
      <div class="mm-chips">
        <span class={`mm-chip ${phaseClass(n)}`}>{worker ? shortStatus(n) : statusLabel(n)}</span>
        <span class="mm-chip mm-kind-chip"><Kind node={n} />{kindLabel(n)}</span>
        {worker && <span class="mm-chip mm-worker">Worker · {worker}</span>}
        {route && <span class="mm-chip">{route}</span>}
        {runner && <span class="mm-chip" title={command}>{runner}</span>}
        {skillsLabel(n) && <span class="mm-chip">{skillsLabel(n)}</span>}
        {n.answeredBy && <span class="mm-chip">{n.answeredBy === "user" ? "You answered here" : "Recorded by the lead"}</span>}
        {n.optional && <span class="mm-chip">optional</span>}
        {n.origin > 0 && <span class="mm-chip">added by edit {n.origin}</span>}
        {n.removed && <span class="mm-chip">removed by edit {n.removed}</span>}
      </div>
      {onReply && n.ask && <div class="mm-detail-approval"><Markdown class="mm-question" text={n.text} /><ApprovalBox key={n.ask} node={n} data={data} onOpen={follow} /></div>}
      {messages.length > 0 && <div class="mm-detail-messages"><h3>Messages · {messages.length}</h3><MessageList messages={messages} data={data} onOpen={follow} /></div>}
      {n.summary && <div class="mm-detail-summary"><h3>Summary</h3><Written node={n} text={n.summary} class={phase === "failed" ? "mm-error" : ""} /></div>}
      {n.result !== undefined && <div class="mm-detail-result"><h3>Result</h3><pre>{JSON.stringify(n.result, null, 2)}</pre></div>}
      {n.outputs?.length ? <p class="mm-muted">Outputs · {n.outputs.join(", ")}</p> : null}
      {links("Needs", needs, shortStatus)}
      {links("Needed by", dependents, shortStatus)}
      {roots && links("Blocked by", data.nodes.filter((other) => roots.has(other.id)), (other) => directNeeds(other) ? `Direct prerequisite · ${shortStatus(other)}` : shortStatus(other))}
      {links("Blocks", affected, (other) => directDependent(other) ? `Direct dependent · ${shortStatus(other)}` : shortStatus(other))}
      {phase !== "removed" && (
        <details key={n.id + "-rerun"}>
          <summary>Rerun impact · {downstream.length} downstream</summary>
          <p>Rerunning this node forces a fresh attempt.</p>
          {downstream.length > 0 && <>
            <p>Downstream nodes are reevaluated and may reuse cached results.</p>
            {links("Reevaluated", downstream)}
          </>}
        </details>
      )}
      <details key={n.id + "-command"}><summary>{n.kind === "agent" ? "Instruction" : n.kind === "approval" ? "Question" : "Command"}</summary><Written node={n} text={n.text} /></details>
      <Attempts key={n.id} node={n} elapsed={data.duration} />
    </>
  );
}

function Attempts({ node: n, elapsed }: { node: MapNode; elapsed: number }) {
  const shown = n.segments.filter((s) => s.kind !== "wait");
  let waiting = 0;
  let active = 0;
  for (const segment of n.segments) {
    const duration = Math.max(0, (segment.end ?? elapsed) - segment.start);
    if (segment.kind === "wait") waiting += duration;
    if (segment.kind === "work" || segment.kind === "run") active += duration;
  }
  return (
    <>
      {shown.length < n.segments.length && (
        <p>Across all attempts · Waiting {secs(waiting)} · Active {secs(active)}</p>
      )}
      <details>
        <summary>Attempts · {shown.length}</summary>
        {shown.length === 0 ? <p class="mm-muted">Not run yet.</p> : (
          <ol class="mm-tries">
            {shown.map((s) => (
              <li>
                <span class="mm-muted">
                  {secs(s.start)} – {s.end === undefined ? "…" : secs(s.end)}
                  {s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ""}
                  {s.by ? ` · ${s.by}` : ""}
                </span>
                <span class={`mm-st k-${segTone(s)}`}>{s.status}</span>
                {s.summary && <Written node={n} text={s.summary} />}
              </li>
            ))}
          </ol>
        )}
      </details>
    </>
  );
}
