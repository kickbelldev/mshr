/**
 * mshr 실행 지도 UI (Preact). msh map의 HTML 한 장과 MCP 앱 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바)이 같이 쓴다.
 * 데이터(MapData)가 바뀌면 update()로 넘긴다: 바뀐 부분만 다시 그리고, 스크롤·고른 노드·펼침 상태는 그대로 둔다.
 * 이 폴더(packages/cli/ui)는 CLI 코드에 기대지 않는다. 나중에 별도 UI 패키지로 옮길 수 있다.
 */
import type { MapData, MapNode, MapSegment } from "@mshr/core";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import { layout } from "./layout.js";

/** 화면을 띄운 쪽(MCP 앱)이 주는 조작. msh map HTML 한 장에는 없다. */
export interface Controls {
  live?: boolean;
  projects?: string[];
  cwd?: string;
  onPick?: (project: string) => void;
  onRefresh?: () => void;
  onSidePanel?: () => void;
  /** 그래프를 못 그릴 때 보여 줄 말 (그래프가 아직 없음, 조회 실패). 이때도 프로젝트 선택과 새로 고침은 남는다. */
  message?: string;
}

const NODE_W = 164;
const NODE_H = 56;
const GAP_X = 40;
/** 맞춤 보기에서 이보다 작게는 줄이지 않는다 (글자가 안 읽힌다): 그때는 가로로 넘긴다. */
const MIN_SCALE = 0.6;

const secs = (s: number) => (s < 90 ? `${s.toFixed(1)}s` : s < 5400 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`);
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const STATUS_LABEL: Record<string, string> = {
  pending: "pending",
  ready: "ready",
  running: "running",
  claimed: "working",
  succeeded: "done",
  cached: "cached",
  failed: "failed",
  blocked: "blocked",
  skipped: "skipped",
  removed: "removed",
};
/** 에이전트 노드를 기다리는 쪽: 헤드리스 러너는 곧 시작하고(queued), 나머지는 그 담당자를 기다린다. 판정은 core(routeOf)가 한다. */
const statusLabel = (n: MapNode) => {
  if (n.kind === "agent" && n.status === "ready") return n.route?.kind === "headless" ? "queued" : `waiting for ${n.owner ?? "agent"}`;
  if (n.status === "claimed" && n.claimedBy) return `working · ${n.claimedBy}`;
  return STATUS_LABEL[n.status] ?? n.status;
};
/** 노드 카드는 좁아서 상태는 짧게, 누가 맡는지는 따로 적는다(모델은 상세에서). */
const shortStatus = (n: MapNode) => {
  if (n.kind === "agent" && n.status === "ready") return n.route?.kind === "headless" ? "queued" : "waiting";
  return STATUS_LABEL[n.status] ?? n.status;
};
const handler = (n: MapNode) => {
  if (n.status === "claimed" && n.claimedBy) return n.claimedBy;
  if (n.kind !== "agent") return undefined;
  return n.route?.kind === "lead" ? "lead" : n.owner;
};
const who = (n: MapNode) => {
  if (n.kind !== "agent" || !n.owner) return undefined;
  return n.model ? `${n.owner} · ${n.model}` : n.owner;
};

/**
 * 같은 이름으로 계획을 교체하면 planId이 바뀐다. 같은 계획을 다시 읽을 때만 화면 상태를 유지한다.
 */
export const targetOf = (data: MapData, controls: Controls): string =>
  JSON.stringify([controls.cwd ?? "", data.graph ?? "", data.planId ?? data.startedAt]);

type Selection = Pick<MapNode, "id" | "origin" | "removed">;

/** 조회 사이에 삭제 후 같은 ID로 다시 추가한 노드는 origin이 다르다. */
export function selectionIn<T extends Selection>(nodes: T[], picked: Selection | null): T | null {
  if (!picked) return null;
  return nodes.find((n) => n.id === picked.id && n.origin === picked.origin && n.removed === picked.removed) ?? null;
}

function App({ data, controls }: { data: MapData; controls: Controls }) {
  const [picked, setPicked] = useState<Selection | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const nodes = useMemo(() => data.nodes.filter((n) => showRemoved || n.status !== "removed"), [data, showRemoved]);
  // 그래프·상세·타임라인은 모두 이 값 하나를 쓴다.
  const sel = selectionIn(nodes, picked);
  const selected = sel?.id ?? null;
  if (picked && !sel) setPicked(null);
  const pick = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const { origin, removed } = node;
    setPicked((cur) => (cur?.id === id ? null : { id, origin, removed }));
  };

  return (
    <div class="mm">
      <Header data={data} controls={controls} />
      <div class={`mm-main${sel ? " has-detail" : ""}`}>
        <section class="mm-card mm-graph">
          <div class="mm-card-head">
            <h2>Graph</h2>
            {data.nodes.some((n) => n.status === "removed") && (
              <label class="mm-toggle">
                <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved((e.target as HTMLInputElement).checked)} />
                removed nodes
              </label>
            )}
          </div>
          <Graph nodes={nodes} selected={selected} onPick={pick} />
        </section>
        {sel && <Detail node={sel} data={data} onClose={() => setPicked(null)} />}
      </div>
      <section class="mm-card">
        <div class="mm-card-head">
          <h2>Timeline</h2>
          <div class="mm-legend">
            <span><i class="k-ok" />done</span>
            <span><i class="k-fail" />failed</span>
            <span><i class="k-cache" />cached</span>
            <span><i class="k-work" />running</span>
            <span><i class="k-wait" />waiting</span>
          </div>
        </div>
        <Timeline nodes={nodes} data={data} selected={selected} onPick={pick} />
      </section>
    </div>
  );
}

function Header({ data, controls }: { data: MapData; controls: Controls }) {
  const live = data.nodes.filter((n) => n.status !== "removed");
  const count = (...st: string[]) => live.filter((n) => st.includes(n.status)).length;
  const waitingFor = (lead: boolean) =>
    live.filter((n) => n.kind === "agent" && n.status === "ready" && n.route?.kind !== "headless" && (n.route?.kind === "lead") === lead).length;
  const cost = data.nodes.flatMap((n) => n.segments).reduce((a, s) => a + (s.costUsd ?? 0), 0);
  const stats: [string, string, string?][] = [
    [String(live.length), "nodes"],
    [String(count("succeeded", "cached", "skipped")), "done"],
  ];
  if (count("running", "claimed")) stats.push([String(count("running", "claimed")), "running", "work"]);
  if (waitingFor(true)) stats.push([String(waitingFor(true)), "waiting for lead agent", "wait"]);
  if (waitingFor(false)) stats.push([String(waitingFor(false)), "waiting for members", "wait"]);
  if (count("failed")) stats.push([String(count("failed")), "failed", "fail"]);
  if (cost > 0 || data.budget?.usd) stats.push([`$${cost.toFixed(2)}`, data.budget?.usd ? `of $${data.budget.usd}` : "agent cost"]);
  if (data.budget?.agentRuns) stats.push([`${data.budget.spent.runs}`, `of ${data.budget.agentRuns} agent runs`]);
  if (data.budget?.reachedAt !== undefined) stats.push([`at ${secs(data.budget.reachedAt)}`, "budget reached", "fail"]);
  stats.push([secs(data.duration), "elapsed"]);
  const { cwd } = controls;

  return (
    <header class="mm-head">
      <div class="mm-title">
        <h1>
          {data.graph ?? (cwd ? base(cwd) : "mshr map")}
          {controls.live && <span class="mm-live" title="Updating while nodes run">live</span>}
        </h1>
        <p class="mm-sub">
          {[data.source, `planned ${new Date(data.startedAt).toLocaleString()}`, data.patches.length ? `${data.patches.length} graph edits` : ""].filter(Boolean).join(" · ")}
        </p>
      </div>
      <Actions controls={controls} />
      <ul class="mm-stats">
        {stats.map(([v, l, tone]) => (
          <li class={tone ? `t-${tone}` : ""}>
            <b>{v}</b>
            <span>{l}</span>
          </li>
        ))}
      </ul>
    </header>
  );
}

function Graph({ nodes, selected, onPick }: { nodes: MapNode[]; selected: string | null; onPick: (id: string) => void }) {
  // 모양(노드와 의존)이 같으면 배치를 다시 계산하지 않는다: 상태만 바뀌는 새로 고침에 노드가 움직이지 않게.
  const shape = nodes.map((n) => `${n.id}<${n.needs.join(",")}`).join("|");
  // 같은 층 안에서는 먼저 시작한 노드가 위에 오게, 시작 시각 순으로 넘긴다.
  const lay = useMemo(() => {
    const t = (n: MapNode) => n.segments[0]?.start ?? Infinity;
    const ordered = nodes.map((n, i) => ({ n, i })).sort((a, b) => t(a.n) - t(b.n) || a.i - b.i);
    return layout(
      ordered.map(({ n }) => ({ id: n.id, needs: n.needs })),
      { nodeWidth: NODE_W, nodeHeight: NODE_H, gapX: GAP_X, gapY: 12, pad: 12 },
    );
  }, [shape]);
  // 맞춤: 가로 폭에 그래프 전체가 들어오게 줄인다 (왼쪽에서 오른쪽 흐름이 한눈에 보이게).
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  const [fit, setFit] = useState(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const room = avail > 0 ? avail / lay.width : 1;
  const scale = fit ? Math.min(1, Math.max(MIN_SCALE, room)) : 1;
  const near = useMemo(() => {
    if (!selected) return null;
    const s = new Set([selected]);
    for (const n of nodes) {
      if (n.id === selected) n.needs.forEach((d) => s.add(d));
      if (n.needs.includes(selected)) s.add(n.id);
    }
    return s;
  }, [selected, nodes]);

  return (
    <div class="mm-scroll" ref={box}>
      {room < 1 && (
        <button class="mm-btn mm-fit" onClick={() => setFit(!fit)} title={fit ? "Show at full size" : "Fit the graph to the width"}>
          {fit ? "100%" : "Fit"}
        </button>
      )}
      <div class="mm-sizer" style={{ width: lay.width * scale, height: lay.height * scale }}>
      <div class="mm-canvas" style={{ width: lay.width, height: lay.height, transform: scale < 1 ? `scale(${scale})` : undefined }}>
        <svg class="mm-edges" width={lay.width} height={lay.height} aria-hidden="true">
          {lay.edges.map((e) => {
            const hot = selected !== null && (e.from === selected || e.to === selected);
            return <path key={`${e.from}>${e.to}`} d={e.d} class={hot ? "hot" : near ? "dim" : ""} />;
          })}
        </svg>
        {nodes.map((n) => {
          const b = lay.boxes.get(n.id);
          if (!b) return null;
          const tries = n.segments.filter((s) => s.kind === "run" || s.kind === "work").length;
          const by = handler(n);
          return (
            <button
              key={n.id}
              class={`mm-node k-${n.kind} s-${n.status}${n.origin > 0 ? " added" : ""}${selected === n.id ? " sel" : ""}${near && !near.has(n.id) ? " dim" : ""}`}
              style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: NODE_W, height: NODE_H }}
              onClick={() => onPick(n.id)}
              title={n.text}
            >
              <span class="mm-node-top">
                <span class="mm-dot" />
                <span class="mm-node-title">{n.title ?? n.id}</span>
              </span>
              <span class="mm-node-meta">
                {n.title && <span class="mm-mono">{n.id}</span>}
                <span class="mm-state">{shortStatus(n)}{tries > 1 ? ` · ${tries} tries` : ""}</span>
                {by && <span class="mm-by">{by}</span>}
              </span>
            </button>
          );
        })}
      </div>
      </div>
    </div>
  );
}

/** 구간 상태의 색. 상태는 core가 정해 준 값(MapSegment.status)만 쓴다. */
const SEG_TONE: Record<MapSegment["status"], string> = {
  running: "work",
  waiting: "wait",
  stopped: "stop",
  succeeded: "ok",
  failed: "fail",
  cached: "cache",
  skipped: "cache",
};
const segTone = (s: MapSegment) => SEG_TONE[s.status] ?? "cache";

function Timeline({ nodes, data, selected, onPick }: { nodes: MapNode[]; data: MapData; selected: string | null; onPick: (id: string) => void }) {
  const span = Math.max(data.duration, 1);
  const rows = [...nodes].sort((a, b) => (a.segments[0]?.start ?? 1e9) - (b.segments[0]?.start ?? 1e9) || a.id.localeCompare(b.id));
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((s) => span / s <= 8) ?? 7200;
  const ticks: number[] = [];
  for (let t = 0; t <= span + 1e-6; t += step) ticks.push(t);
  const pct = (t: number) => `${(Math.min(t, span) / span) * 100}%`;

  return (
    <div class="mm-tl">
      <div class="mm-tl-axis">
        <span />
        <div class="mm-tl-track">
          {ticks.map((t) => (
            <span class="mm-tick" style={{ left: pct(t) }}>
              {secs(t)}
            </span>
          ))}
        </div>
      </div>
      {rows.map((n) => (
        <div key={n.id} class={`mm-tl-row${selected === n.id ? " sel" : ""}${n.status === "removed" ? " gone" : ""}`} onClick={() => onPick(n.id)}>
          <span class="mm-tl-label" title={n.id}>
            {n.title ?? n.id}
          </span>
          <div class="mm-tl-track">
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
          </div>
        </div>
      ))}
    </div>
  );
}

function Detail({ node: n, data, onClose }: { node: MapNode; data: MapData; onClose: () => void }) {
  const shown = n.segments.filter((s) => s.kind !== "wait");
  const command = n.runner ? data.runners?.[n.runner] : undefined;
  return (
    <aside class="mm-card mm-detail" aria-live="polite">
      <div class="mm-card-head">
        <div>
          <h2>{n.title ?? n.id}</h2>
          {n.title && <p class="mm-mono mm-muted">{n.id}</p>}
        </div>
        <button class="mm-btn mm-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div class="mm-chips">
        <span class={`mm-chip s-${n.status}`}>{statusLabel(n)}</span>
        <span class="mm-chip">{n.kind === "agent" ? "agent" : "run"}</span>
        {who(n) && <span class="mm-chip" title={command}>{who(n)}</span>}
        {n.optional && <span class="mm-chip">optional</span>}
        {n.origin > 0 && <span class="mm-chip">added by edit {n.origin}</span>}
        {n.removed && <span class="mm-chip">removed by edit {n.removed}</span>}
      </div>
      {n.needs.length > 0 && <p class="mm-muted mm-small">needs {n.needs.join(", ")}</p>}
      {n.outputs && <p class="mm-muted mm-small">outputs {n.outputs.join(", ")}</p>}
      <pre>{n.text}</pre>
      {n.result !== undefined && (
        <>
          <h3>Result</h3>
          <pre>{JSON.stringify(n.result, null, 2)}</pre>
        </>
      )}
      <h3>Attempts</h3>
      {shown.length === 0 ? (
        <p class="mm-muted mm-small">Not run yet.</p>
      ) : (
        <ol class="mm-tries">
          {shown.map((s) => (
            <li>
              <span class="mm-muted">
                {secs(s.start)} – {s.end === undefined ? "…" : secs(s.end)}
                {s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ""}
                {s.by ? ` · ${s.by}` : ""}
              </span>
              <span class={`mm-st k-${segTone(s)}`}>{s.status}</span>
              {s.summary && <pre>{s.summary}</pre>}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

function Actions({ controls }: { controls: Controls }) {
  const { projects = [], cwd } = controls;
  const list = cwd && !projects.includes(cwd) ? [cwd, ...projects] : projects;
  return (
    <div class="mm-actions">
      {list.length > 1 && controls.onPick && (
        <select class="mm-select" title="Project" value={cwd} onChange={(e) => controls.onPick!((e.target as HTMLSelectElement).value)}>
          {list.map((p) => (
            <option value={p} title={p}>
              {base(p)}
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
        <button class="mm-btn" onClick={controls.onRefresh} title="Refresh">
          Refresh
        </button>
      )}
    </div>
  );
}

/** 그래프가 없을 때: 이유와 함께 프로젝트 선택·새로 고침을 그대로 둔다 (다른 프로젝트로 돌아갈 수 있게). */
function Empty({ controls }: { controls: Controls }) {
  return (
    <div class="mm">
      <header class="mm-head">
        <div class="mm-title">
          <h1>{controls.cwd ? base(controls.cwd) : "mshr map"}</h1>
          {controls.cwd && <p class="mm-sub">{controls.cwd}</p>}
        </div>
        <Actions controls={controls} />
      </header>
      <p class="mm-empty">{controls.message ?? "No graph yet."}</p>
    </div>
  );
}

/** data가 null이면 controls.message와 조작만 그린다. update(null, …)로 그래프 없는 화면으로 바꿀 수 있다. */
export function mount(el: HTMLElement, data: MapData | null, controls: Controls = {}) {
  let cur = { data, controls };
  const draw = () =>
    render(cur.data ? <App key={targetOf(cur.data, cur.controls)} data={cur.data} controls={cur.controls} /> : <Empty controls={cur.controls} />, el);
  draw();
  return {
    update(next?: MapData | null, nextControls?: Controls) {
      cur = { data: next === undefined ? cur.data : next, controls: nextControls ?? cur.controls };
      draw();
    },
  };
}
