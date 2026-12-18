import { useState } from "preact/hooks";
import { Icon, StatusIcon } from "./icons.js";
import type { MapData, MapNode } from "@mshr/core";
import { base, phaseIn, projectLabels, secs, type Controls, type Paths } from "./format.js";
import { ATTENTION, PHASE_LABEL, PROGRESS, type Phase } from "./phase.js";

/** 할 일 줄에 한 번에 보이는 노드 수. 나머지는 "+N"으로 줄인다. */
const ATTENTION_MAX = 2;

function RunTitle({ controls: { cwd, live }, data }: { controls: Controls; data?: MapData }) {
  const caption = data ? [
    cwd && data.graph && base(cwd),
    data.source !== "-" && data.source,
    `Planned ${new Date(data.startedAt).toLocaleString()}`,
    data.patches.length > 0 && `${data.patches.length} graph edits`,
  ].filter(Boolean).join(" · ") : cwd;
  return (
    <div class="mm-title">
      <h1>
        <span class="mm-run-icon"><Icon name="Graph" size={18} /></span>
        <span>{data?.graph ?? (cwd ? base(cwd) : "mshr map")}</span>
        {data && live && <span class="mm-live" title="Updating while nodes run">live</span>}
      </h1>
      {caption && <p class="mm-sub">{caption}</p>}
    </div>
  );
}

export function Header({ data, controls, selected, onGoTo, paths, overview }: { paths: Paths; overview: boolean; data: MapData; controls: Controls; selected: string | null; onGoTo: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const live = data.nodes.filter((n) => n.status !== "removed");
  const byPhase = new Map<Phase, MapNode[]>();
  for (const n of live) {
    const p = phaseIn(n);
    if (!byPhase.has(p)) byPhase.set(p, []);
    byPhase.get(p)!.push(n);
  }
  const count = (p: Phase) => byPhase.get(p)?.length ?? 0;
  const attention = ATTENTION.flatMap((p) => (byPhase.get(p) ?? []).filter((n) => p !== "failed" || !n.optional));
  const warnings = live.filter((n) => n.optional && phaseIn(n) === "failed");
  const endedWithFailures = data.pace === "stop" && count("failed") > 0;
  const cached = live.filter((n) => n.status === "cached").length;
  const skipped = live.filter((n) => n.status === "skipped").length;
  const impact = new Map<string, number>();
  for (const roots of paths.values()) for (const id of roots) impact.set(id, (impact.get(id) ?? 0) + 1);
  const cost = data.nodes.flatMap((n) => n.segments).reduce((a, s) => a + (s.costUsd ?? 0), 0);
  const stats: [string, string, string?][] = [];
  if (cost > 0 || data.budget?.usd) stats.push([`$${cost.toFixed(2)}`, data.budget?.usd ? `of $${data.budget.usd}` : "agent cost"]);
  if (data.budget?.agentRuns) stats.push([`${data.budget.spent.runs}`, `of ${data.budget.agentRuns} agent runs`]);
  if (data.budget?.reachedAt !== undefined) stats.push([`at ${secs(data.budget.reachedAt)}`, "budget reached", "fail"]);
  stats.push([secs(data.duration), "elapsed"]);

  return (
    <header class="mm-head">
      <RunTitle controls={controls} data={data} />
      <Actions controls={controls} />
      {controls.message && <p class="mm-stale" role="status">{controls.message}</p>}
      <div class="mm-progress">
        <div class="mm-progress-top">
          <b>
            {endedWithFailures
              ? warnings.length === count("failed") ? "Finished with warnings" : "Finished with failures"
              : <>{count("done")} / {live.length} completed</>}
          </b>
          <ul class="mm-stats">
            {stats.map(([v, l, tone]) => (
              <li class={tone ? `t-${tone}` : ""}>
                <b>{v}</b> <span>{l}</span>
              </li>
            ))}
          </ul>
        </div>
        <div class="mm-bar-track" role="img" aria-label={PROGRESS.filter(count).map((p) => `${count(p)} ${PHASE_LABEL[p]}`).join(", ")}>
          {PROGRESS.filter(count).map((p) => (
            <i class={`p-${p}`} style={{ flexGrow: count(p) }} title={`${count(p)} ${PHASE_LABEL[p]}`} />
          ))}
        </div>
        <ul class="mm-progress-key">
          {endedWithFailures && <li>{count("done")} / {live.length} completed</li>}
          {cached > 0 && <li>{cached} cached</li>}
          {skipped > 0 && <li>{skipped} skipped</li>}
          {warnings.length > 0 && <li>{warnings.length} optional failed</li>}
          {PROGRESS.filter((p) => p !== "done" && count(p) > (p === "failed" ? warnings.length : 0)).map((p) => (
            <li class={`p-${p}`}>
              <i />
              {count(p) - (p === "failed" ? warnings.length : 0)} {PHASE_LABEL[p]}
            </li>
          ))}
        </ul>
      </div>
      {!overview && attention.length > 0 && (
        <div class="mm-todo">
          {attention.slice(0, expanded ? undefined : ATTENTION_MAX).map((n) => (
            <button key={n.id} class={`mm-todo-item p-${phaseIn(n)}${selected === n.id ? " sel" : ""}`} onClick={() => onGoTo(n.id)} title={n.summary ?? n.id}>
              <StatusIcon node={n} />
              <span class="mm-todo-name">{n.title ?? n.id}</span>
              <span class="mm-todo-why">{phaseIn(n) === "failed" ? `Failed${impact.has(n.id) ? " · blocks " + impact.get(n.id) : ""}` : `Waiting for ${n.owner ?? "agent"}`}</span>
              <Icon name="next" />
            </button>
          ))}
          {attention.length > ATTENTION_MAX && (
            <button class="mm-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show less" : `+${attention.length - ATTENTION_MAX} more`}
            </button>
          )}
        </div>
      )}
    </header>
  );
}

function Actions({ controls }: { controls: Controls }) {
  const { projects = [], cwd } = controls;
  const list = cwd && !projects.includes(cwd) ? [cwd, ...projects] : projects;
  const labels = projectLabels(list);
  return (
    <div class="mm-actions">
      {list.length > 1 && controls.onPick && (
        <select class="mm-select" aria-label="Project" title={cwd ?? list[0]} value={cwd} onChange={(e) => controls.onPick!((e.target as HTMLSelectElement).value)}>
          {list.map((p, i) => (
            <option value={p} title={p}>
              {labels[i]}
            </option>
          ))}
        </select>
      )}
      {controls.onSidePanel && (
        <button class="mm-btn" onClick={controls.onSidePanel}>
          Side panel
        </button>
      )}
      {controls.onRefresh && (
        <button class="mm-btn" onClick={controls.onRefresh} aria-label="Refresh" title="Refresh">
          <Icon name="refresh" />
        </button>
      )}
    </div>
  );
}

/** 그래프가 없을 때: 이유와 함께 프로젝트 선택·새로 고침을 그대로 둔다 (다른 프로젝트로 돌아갈 수 있게). */
export function Empty({ controls }: { controls: Controls }) {
  return (
    <div class="mm">
      <header class="mm-head">
        <RunTitle controls={controls} />
        <Actions controls={controls} />
      </header>
      <p class="mm-empty">{controls.message ?? "No graph yet."}</p>
    </div>
  );
}
