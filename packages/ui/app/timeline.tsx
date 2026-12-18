import type { MapData, MapNode } from "@mshr/core";
import { kindLabel, secs, segTone, shortStatus, statusLabel, useWidth } from "./format.js";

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
  if (t < 60) return `${t}s`;
  if (t < 3600) return t % 60 ? `${Math.floor(t / 60)}m ${t % 60}s` : `${t / 60}m`;
  const m = Math.round((t % 3600) / 60);
  return m ? `${Math.floor(t / 3600)}h ${m}m` : `${t / 3600}h`;
}

export function Timeline({ nodes, data, selected, onPick }: { nodes: MapNode[]; data: MapData; selected: string | null; onPick: (id: string) => void }) {
  const span = Math.max(data.duration, 1);
  const rows = [...nodes].sort((a, b) => (a.segments[0]?.start ?? 1e9) - (b.segments[0]?.start ?? 1e9) || a.id.localeCompare(b.id));
  // 눈금 수는 축 폭에 맞춘다: 좁은 사이드 패널에서 글자가 겹치지 않게.
  const [axis, axisWidth] = useWidth<HTMLDivElement>();
  const ticks = ticksFor(span, axisWidth);
  const pct = (t: number) => `${(Math.min(t, span) / span) * 100}%`;

  return (
    <>
      <div class="mm-legend">
        <span><i class="k-ok" />Done</span>
        <span><i class="k-fail" />Failed</span>
        <span><i class="k-cache" />Cached / skipped</span>
        <span><i class="k-work" />Running</span>
        <span><i class="k-wait" />Waiting</span>
      </div>
      <div class="mm-tl">
        <div class="mm-tl-axis">
          <span />
          <div class="mm-tl-track" ref={axis}>
            {ticks.map((t) => (
              <span class="mm-tick" style={{ left: pct(t) }}>
                {tickLabel(t)}
              </span>
            ))}
          </div>
        </div>
        {rows.map((n) => {
          const name = n.title && n.title !== n.id ? `${n.title} (${n.id})` : n.id;
          const label = `${name} · ${kindLabel(n)} · ${statusLabel(n)}`;
          return (
            <button type="button" key={n.id} aria-pressed={selected === n.id} aria-label={label} title={label} class={`mm-tl-row k-${n.kind}${selected === n.id ? " sel" : ""}${n.status === "removed" ? " gone" : ""}`} onClick={() => onPick(n.id)}>
              <span class="mm-tl-label">
                <strong>{n.title ?? n.id}</strong>
                <span class="mm-row-meta">
                  <span class="mm-node-kind">{kindLabel(n)}</span>
                  <span>{shortStatus(n)}</span>
                </span>
              </span>
              <span class="mm-tl-track">
                {ticks.map((t) => (
                  <i class="mm-grid" style={{ left: pct(t) }} />
                ))}
                {data.budget?.reachedAt !== undefined && <i class="mm-budget" style={{ left: pct(data.budget.reachedAt) }} title="budget reached" />}
                {data.patches.map((p, i) => (
                  <i class="mm-patch" style={{ left: pct(p.t) }} title={`edit ${i + 1}: ${p.ops.join(", ")}`} />
                ))}
                {n.segments.map((s) => {
                  const end = s.end ?? data.duration;
                  return (
                    <i
                      class={`mm-bar k-${segTone(s)}${s.end === undefined && s.kind !== "wait" ? " open" : ""}`}
                      style={{ left: pct(s.start), width: `max(3px, ${((Math.min(end, span) - s.start) / span) * 100}%)` }}
                      title={`${s.status} · ${secs(s.start)}–${secs(end)}${s.by ? ` · ${s.by}` : ""}${s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ""}`}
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
