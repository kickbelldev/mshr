import type { MapData, MapNode } from "@mshr/core";
import { kindLabel, phaseClass, secs, segTone, shortStatus, showTaskId, statusLabel, useWidth, workerName } from "./format.js";
import { Kind, StatusIcon } from "./icons.js";
import { say } from "./words.js";

/** 눈금 사이를 이만큼은 띄운다 (px). 폭을 아직 모르면 8칸. */
const TICK_SPACE = 64;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];

/**
 * 눈금 시각. 간격은 축 폭에 들어가는 만큼 둥근 값으로 고르고, 그 간격으로는 0 하나만 남을 때(간격이 실행 시간보다 길 때)는
 * 끝 시각을 눈금으로 둔다: 축에 늘 소요 시간이 읽히게.
 */
export function ticksFor(span: number, width: number): number[] {
  const most = width > 0 ? Math.max(2, Math.floor(width / TICK_SPACE)) : 8;
  const step = TICK_STEPS.find((s) => span / s <= most) ?? Math.ceil(span / most / 3600) * 3600;
  const ticks: number[] = [];
  for (let t = 0; t <= span + 1e-6; t += step) ticks.push(t);
  if (ticks.length < 2) ticks.push(span);
  return ticks;
}

/** 눈금 글자: 초 단위로 반올림해 소수점 없이 (30s, 1m, 1m 30s, 2h). */
export function tickLabel(seconds: number): string {
  const t = Math.round(seconds);
  if (t < 60) return say("{s}s", { s: t });
  if (t < 3600) return t % 60 ? say("{m}m {s}s", { m: Math.floor(t / 60), s: t % 60 }) : say("{m}m", { m: t / 60 });
  const minutes = Math.round(t / 60);
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? say("{h}h {m}m", { h: hours, m: minutes % 60 }) : say("{h}h", { h: hours });
}

/** 화면에 적을 때 say로 옮긴다. */
export const tones = [
  ["ok", "Done"], ["fail", "Failed"], ["cache", "Cached / skipped"],
  ["work", "Running"], ["wait", "Waiting"], ["stop", "Stopped"],
] as const;

function Legend({ nodes, data }: { nodes: MapNode[]; data: MapData }) {
  const present = new Set(nodes.flatMap((n) => n.segments.map(segTone)));
  return (
    <div class="mm-legend mm-tl-legend" role="group" aria-label={say("Timeline legend")}>
      <strong>{say("Elapsed")} · {secs(data.duration)}</strong>
      {tones.map(([tone, label]) => present.has(tone) && <span key={tone}><i class={`k-${tone}`} />{say(label)}</span>)}
      {data.budget?.reachedAt !== undefined && <span><i class="mm-budget-key" />{say("Budget reached")} · {secs(data.budget.reachedAt)}</span>}
      {data.patches.length > 0 && <details class="mm-tl-edits">
        <summary><i class="mm-edit-key" />{say("Graph edits")} · {data.patches.length}</summary>
        <ol>{data.patches.map((p) => <li><b>{secs(p.t)}</b> · {p.ops.join(", ")}</li>)}</ol>
      </details>}
    </div>
  );
}

function timing(node: MapNode, duration: number) {
  const first = node.segments[0];
  const last = node.segments.at(-1);
  if (!first || !last) return;
  const attempts = node.segments.filter((s) => s.kind === "work" || s.kind === "run").length;
  const elapsed = secs((last.end ?? duration) - first.start);
  return attempts > 1 ? `${elapsed} · ${say("{n} tries", { n: attempts })}` : elapsed;
}

export function Timeline({ nodes, data, selected, lit, onPick }: {
  nodes: MapNode[]; data: MapData; selected: string | null; lit: Set<string> | null; onPick: (id: string) => void;
}) {
  const rows = [...nodes].sort((a, b) => (a.segments[0]?.start ?? Infinity) - (b.segments[0]?.start ?? Infinity) || a.id.localeCompare(b.id));
  const [axis, axisWidth] = useWidth<HTMLDivElement>();
  const span = Math.max(data.duration, 1);
  const ticks = ticksFor(span, axisWidth);
  const pct = (t: number) => `${(Math.min(t, span) / span) * 100}%`;
  return (
    <>
      <Legend nodes={nodes} data={data} />
      <div class="mm-tl">
        <div class="mm-tl-axis">
          <span class="mm-tl-origin">{say("Time since start")}</span>
          <div class="mm-tl-track" ref={axis}>
            {ticks.map((t) => <span class="mm-tick" style={{ left: pct(t) }}>{tickLabel(t)}</span>)}
          </div>
        </div>
        {rows.map((n) => {
          const name = showTaskId(n) ? `${n.title} (${n.id})` : n.title ?? n.id;
          const label = `${name} · ${kindLabel(n)} · ${statusLabel(n)}`;
          const elapsed = timing(n, data.duration);
          return (
            <button type="button" key={n.id} data-row={n.id} class={`mm-tl-row k-${n.kind} ${phaseClass(n)}${n.status === "removed" ? " gone" : ""}${lit && !lit.has(n.id) ? " dim" : ""}`}
              aria-pressed={selected === n.id} aria-label={label} aria-description={elapsed && `${say("Elapsed")} ${elapsed}`} title={label} onClick={() => onPick(n.id)}>
              <span class="mm-tl-label">
                <strong><StatusIcon node={n} /><span>{n.title ?? n.id}</span></strong>
                <span class="mm-row-meta">
                  <Kind node={n} />
                  <span>{shortStatus(n)}</span>
                  {elapsed && <span class="mm-time">{elapsed}</span>}
                </span>
              </span>
              <span class="mm-tl-track">
                {ticks.map((t) => <i class="mm-grid" style={{ left: pct(t) }} />)}
                {data.budget?.reachedAt !== undefined && <i class="mm-budget" style={{ left: pct(data.budget.reachedAt) }} title={say("budget reached")} />}
                {data.patches.map((p, i) => (
                  <i class="mm-patch" style={{ left: pct(p.t) }} title={`${say("edit {n}", { n: i + 1 })}: ${p.ops.join(", ")}`} />
                ))}
                {n.segments.map((s) => {
                  const end = s.end ?? data.duration;
                  return (
                    <i
                      class={`mm-bar k-${segTone(s)}${s.end === undefined && s.kind !== "wait" ? " open" : ""}`}
                      style={{ left: pct(s.start), width: pct(end - s.start) }}
                      title={`${say(s.status)} · ${secs(end - s.start)} (${secs(s.start)}–${secs(end)})${s.by ? ` · ${workerName(s.by)}` : ""}${s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ""}`}
                    />
                  );
                })}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}
