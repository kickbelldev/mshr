import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { useReplies } from "./reply.js";
import { Icon, Mark, StatusIcon } from "./icons.js";
import type { MapData, MapNode } from "@mshr/core";
import { LEAD, base, phaseIn, runName, secs, type Controls, forUser, oneLine, partyName, summaryLine, workerName, type Paths, type Spot, type Task } from "./format.js";
import { locale, say } from "./words.js";
import { ATTENTION, PHASE_LABEL, PROGRESS, type Phase } from "./phase.js";

/** 작업이 이보다 많으면 진행 막대를 작업마다 나누지 않고 단계마다 하나로 그린다. */
const BAR_TASKS_MAX = 40;
/** 할 일 줄에 한 번에 보이는 노드 수. 나머지는 "+N"으로 줄인다. */
const ATTENTION_MAX = 2;

export function RunTitle({ controls: { cwd, live, onRuns }, data }: { controls: Controls; data?: MapData }) {
  const caption = data ? [
    cwd && (data.title || data.graph) && base(cwd),
    data.title && data.graph,
    data.source !== "-" && data.source,
    say("Planned {time}", { time: new Date(data.startedAt).toLocaleString(locale) }),
    data.patches.length > 0 && say("{n} graph edits", { n: data.patches.length }),
  ].filter(Boolean).join(" · ") : cwd;
  return (
    <div class="mm-title" title={data && caption}>
      {onRuns ? <button class="mm-back" onClick={onRuns} aria-label={say("All runs")} title={say("All runs")}><Icon name="back" /><Mark /></button> : <Mark />}
      <h1>{runName(data ?? {}, cwd)}</h1>
      {data && live && <span class="mm-live" title={say("Updating while nodes run")}>{say("live")}</span>}
      {!data && caption && <p class="mm-sub">{caption}</p>}
    </div>
  );
}

/** 단계별 작업. 지운 작업은 넣지 않는다. */
function byPhase(data: MapData) {
  const phases = new Map<Phase, MapNode[]>();
  for (const n of data.nodes) {
    if (n.status === "removed") continue;
    const p = phaseIn(n);
    const items = phases.get(p);
    if (items) items.push(n);
    else phases.set(p, [n]);
  }
  return (p: Phase) => phases.get(p) ?? [];
}

/** 끝난 수와 단계별 색 막대. outcome: 끝난 실행의 결과를 앞에 붙인다. */
export function Bar({ data, outcome = "" }: { data: MapData; outcome?: string }) {
  const tasks = byPhase(data);
  const count = (p: Phase) => tasks(p).length;
  const { done, total } = summaryOf(data);
  return (
    <>
      <b>{outcome}{say("{done} / {total} completed", { done, total })}</b>
      <div class="mm-bar-track" aria-hidden="true">
        {PROGRESS.filter(count).flatMap((p) => total > BAR_TASKS_MAX
          ? <i key={p} class={`p-${p}`} style={{ flexGrow: count(p) }} />
          : tasks(p).map((n) => <i key={n.id} class={`p-${p}`} />))}
      </div>
    </>
  );
}

/** 실행이 얼마나 갔고 무엇을 썼는지. outcome은 끝난 실행의 결과다. */
export function summaryOf(data: MapData) {
  const tasks = byPhase(data);
  const failed = tasks("failed").length;
  const warnings = tasks("failed").filter((n) => n.optional).length;
  const failures = failed - warnings;
  const outcome = data.pace !== "stop" || !failed ? "" : `${failures ? say("Finished with failures") : say("Finished with warnings")} · `;
  const cost = data.nodes.flatMap((n) => n.segments).reduce((a, s) => a + (s.costUsd ?? 0), 0);
  const stats: [string, string, string?][] = [];
  if (cost > 0 || data.budget?.usd) stats.push([`$${cost.toFixed(2)}`, data.budget?.usd ? say("of {limit}", { limit: `$${data.budget.usd}` }) : say("agent cost")]);
  if (data.budget?.agentRuns) stats.push([`${data.budget.spent.runs}`, say("of {limit} agent runs", { limit: data.budget.agentRuns })]);
  if (data.budget?.reachedAt !== undefined) stats.push([say("at {time}", { time: secs(data.budget.reachedAt) }), say("budget reached"), "fail"]);
  stats.push([secs(data.duration), say("elapsed")]);
  return { stats, outcome, failures, warnings, done: tasks("done").length, total: PROGRESS.reduce((sum, p) => sum + tasks(p).length, 0) };
}

/** "3 running"처럼 단계와 수를 함께 적는다. */
const counted = (n: number, phase: string) => say("{n} {phase}", { n, phase: say(phase) });

/** children: 보기 전환. 넓은 창에서는 제목과 한 줄에 선다. */
export function Header({ data, controls, spot, setSpot, children }: {
  data: MapData; controls: Controls; spot: Spot | null; setSpot: (spot: Spot | null) => void; children: ComponentChildren;
}) {
  const tasks = byPhase(data);
  const count = (p: Phase) => tasks(p).length;
  const { stats, outcome, failures, warnings } = summaryOf(data);

  const label = (p: Phase) => {
    if (p === "failed") return [failures && counted(failures, "failed"), warnings && say("{n} optional failed", { n: warnings })].filter(Boolean).join(" · ");
    if (p !== "done") return counted(count(p), PHASE_LABEL[p]);
    const reused = (["cached", "skipped"] as const).map((s) => [tasks(p).filter((n) => n.status === s).length, s] as const);
    return [counted(count(p), PHASE_LABEL[p]), ...reused.filter(([n]) => n).map(([n, s]) => counted(n, s))].join(" · ");
  };
  const chosen = spot && "phase" in spot ? spot.phase : undefined;

  return (
    <header class="mm-head">
      <RunTitle controls={controls} data={data} />
      {children}
      <ul class="mm-stats">
        {stats.map(([value, name, tone]) => (
          <li key={name} class={tone ? `t-${tone}` : ""}>
            <b>{value}</b> <span>{name}</span>
          </li>
        ))}
      </ul>
      <Actions controls={controls} />
      {controls.message && <p class="mm-stale" role="status">{controls.message}</p>}
      <div class="mm-progress">
        <Bar data={data} outcome={outcome} />
        <div class="mm-progress-key" role="group" aria-label={say("Highlight tasks by status")}>
          {PROGRESS.filter(count).map((p) => (
            <button key={p} class={`p-${p}`} aria-pressed={chosen === p} title={say("Highlight these tasks")}
              onClick={() => setSpot(chosen === p ? null : { phase: p })}>
              <i />{label(p)}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

/** 사람이 손을 써야 하는 작업. 누르면 그래프에서 그 작업을 보여 준다. answersShown: 답장 칸이 이미 보여 그 물음은 뺀다. */
export function Attention({ data, paths, selected, answersShown, onGoTo }: {
  data: MapData; paths: Paths; selected: string | null; answersShown: boolean; onGoTo: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const tasks = byPhase(data);
  const attention = ATTENTION.flatMap((p) => tasks(p).filter((n: Task) => !n.asking && !(answersShown && n.ask) && (p !== "failed" || !n.optional)));
  const { onReply } = useReplies();
  const asked = answersShown ? [] : (data.messages ?? []).filter(forUser);
  if (!attention.length && !asked.length) return null;
  const why = (n: MapNode) => {
    if (phaseIn(n) === "user") return say("Needs approval");
    if (phaseIn(n) !== "failed") return n.owner === LEAD ? say("Waiting for lead agent") : n.owner ? say("Waiting for {name}", { name: workerName(n.owner) }) : say("Waiting for an agent");
    const blocked = [...paths.values()].filter((roots) => roots.has(n.id)).length;
    return blocked ? say("Failed · blocks {n}", { n: blocked }) : say("Failed");
  };
  return (
    <div class="mm-todo">
      {asked.map((m) => {
        const node = m.from.kind === "agent" ? m.from.node : undefined;
        return (
          <button key={m.id} class="mm-todo-item mm-todo-ask p-user" disabled={!node} onClick={() => onGoTo(node!)} title={`${partyName(m.from, data)}: ${oneLine(m.text)}`}>
            <span class="mm-status p-user s-waiting"><Icon name="ask" /></span>
            <span class="mm-todo-name">{oneLine(m.text)}</span>
            <span class="mm-todo-why">{onReply ? say("Answer") : say("Reply to the lead")}</span>
          </button>
        );
      })}
      {attention.slice(0, expanded ? undefined : ATTENTION_MAX).map((n) => (
        <button key={n.id} class={`mm-todo-item p-${phaseIn(n)}${selected === n.id ? " sel" : ""}`} onClick={() => onGoTo(n.id)} title={summaryLine(n) ?? n.id}>
          <StatusIcon node={n} />
          <span class="mm-todo-name">{n.title ?? n.id}</span>
          <span class="mm-todo-why">{why(n)}</span>
        </button>
      ))}
      {attention.length > ATTENTION_MAX && (
        <button class="mm-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? say("Show less") : say("+{n} more", { n: attention.length - ATTENTION_MAX })}
        </button>
      )}
    </div>
  );
}

export function Actions({ controls }: { controls: Controls }) {
  return (
    <div class="mm-actions">
      {controls.onSidePanel && (
        <button class="mm-btn" onClick={controls.onSidePanel}>
          {say("Side panel")}
        </button>
      )}
      {controls.onLess && <button class="mm-btn" onClick={controls.onLess}>{say("Show less")}</button>}
      {controls.onRefresh && (
        <button class="mm-btn" onClick={controls.onRefresh} aria-label={say("Refresh")} title={say("Refresh")}>
          <Icon name="refresh" />
        </button>
      )}
    </div>
  );
}

/** 그래프가 없을 때: 이유와 함께 작업 목록·새로 고침을 그대로 둔다 (다른 실행으로 갈 수 있게). */
export function Empty({ controls }: { controls: Controls }) {
  return (
    <div class="mm">
      <header class="mm-head">
        <RunTitle controls={controls} />
        <Actions controls={controls} />
      </header>
      <p class="mm-empty">{controls.message ?? say("No graph yet.")}</p>
    </div>
  );
}
