/**
 * mshr 실행 지도 UI (Preact). msh map의 HTML 한 장과 MCP 앱 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바)이 같이 쓴다.
 * 데이터(MapData)가 바뀌면 update()로 넘긴다: 바뀐 부분만 다시 그리고, 스크롤·고른 노드·펼침 상태는 그대로 둔다.
 * 이 폴더(@mshr/ui의 app/)는 브라우저 코드만 둔다. HTML에 싣는 쪽은 src/page.ts.
 */
import type { MapData, MapNode, MapSegment } from "@mshr/core";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import { layout, type Direction, type Layout } from "./layout.js";
import { ATTENTION, PHASE_LABEL, PHASE_SHORT, PROGRESS, phaseOf, type Phase } from "./phase.js";

/** 화면을 띄운 쪽(MCP 앱)이 주는 조작. msh map HTML 한 장에는 없다. */
export interface Controls {
  live?: boolean;
  projects?: string[];
  cwd?: string;
  onPick?: (project: string) => void;
  onRefresh?: () => void;
  onSidePanel?: () => void;
  /** 그래프가 없거나 마지막 조회에 실패했을 때 보여 줄 말. 이때도 프로젝트 선택과 새로 고침은 남는다. */
  message?: string;
}

/** 노드 카드 폭: 위에서 아래로 쌓을 때는 한 층이 가로로 늘어서므로 좁게. */
const NODE_W: Record<Direction, number> = { right: 164, down: 140 };
const NODE_H = 52;
/** 층 사이 간격: 옆으로 쌓을 때는 간선이 꺾일 자리가 더 필요하다. */
const LAYER_GAP: Record<Direction, number> = { right: 40, down: 28 };
/** 맞춤 보기에서 이보다 작게는 줄이지 않는다 (글자가 안 읽힌다): 그때는 가로로 넘긴다. */
const MIN_SCALE = 0.6;

/** 요소의 내용 폭 (안쪽 여백·스크롤바 제외). 따라가는 값과 지금 값을 같은 식으로 잰다. */
function contentWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

/**
 * 요소의 내용 폭을 따라간다. 처음 그릴 때는 0.
 * settled(): 지금 화면의 폭이 따라간 값과 같은지 — 같으면 이 폭으로 그린 배치가 최종이다.
 * 다르면 곧 크기 변화 알림이 와서 다시 그린다 (예: 상세 패널이 열려 그래프 칸이 좁아진 직후).
 */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(contentWidth(el)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const settled = () => !!ref.current && Math.abs(contentWidth(ref.current) - width) < 0.5;
  return [ref, width, settled] as const;
}

const secs = (s: number) => (s < 90 ? `${s.toFixed(1)}s` : s < 5400 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`);
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** core가 정해 실어 준 단계. 예전 데이터(phase 없음)만 같은 규칙(phaseOf)으로 계산한다. */
const phaseIn = (n: MapNode): Phase => n.phase ?? phaseOf(n);

/** 상세 칩의 상태: 단계에 누가 맡았는지·누구를 기다리는지를 붙인다. */
const statusLabel = (n: MapNode) => {
  const p = phaseIn(n);
  if (p === "lead" || p === "member") return `waiting for ${n.owner ?? "agent"}`;
  if (p === "working" && n.claimedBy) return `working · ${n.claimedBy}`;
  if (p === "done") return n.status === "succeeded" ? "done" : n.status;
  return PHASE_SHORT[p];
};
/** 카드에 적는 담당: 맡은 쪽, 없으면 맡을 쪽. */
const handler = (n: MapNode) => {
  if (n.status === "claimed" && n.claimedBy) return n.claimedBy;
  if (n.kind !== "agent") return undefined;
  return n.route?.kind === "lead" ? "lead" : n.owner;
};
const who = (n: MapNode) => {
  if (n.kind !== "agent" || !n.owner) return undefined;
  const settings = Object.entries(n.modelEnv ?? {})
    .filter(([name, value]) => value && name !== "MSHR_MODEL_TIER")
    .map(([name, value]) => `${name}=${value}`);
  return [n.owner, n.model, ...settings].filter(Boolean).join(" · ");
};

/**
 * 같은 이름으로 계획을 교체하면 planId이 바뀐다. 같은 계획을 다시 읽을 때만 화면 상태를 유지한다.
 */
export const targetOf = (data: MapData, controls: Controls): string =>
  JSON.stringify([controls.cwd ?? "", data.graph ?? "", data.planId ?? data.startedAt]);

type Selection = Pick<MapNode, "id" | "origin" | "removed">;
/** 그래프에 이 노드를 보여 달라는 요청. seq는 요청마다 늘어난다. */
type Reveal = { id: string; seq: number };

/** 조회 사이에 삭제 후 같은 ID로 다시 추가한 노드는 origin이 다르다. */
export function selectionIn<T extends Selection>(nodes: T[], picked: Selection | null): T | null {
  if (!picked) return null;
  return nodes.find((n) => n.id === picked.id && n.origin === picked.origin && n.removed === picked.removed) ?? null;
}

function App({ data, controls }: { data: MapData; controls: Controls }) {
  const [picked, setPicked] = useState<Selection | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const nodes = useMemo(() => data.nodes.filter((n) => showRemoved || n.status !== "removed"), [data, showRemoved]);
  // 그래프·상세·타임라인·할 일 줄은 모두 이 값 하나를 쓴다.
  const sel = selectionIn(nodes, picked);
  const selected = sel?.id ?? null;
  // 고른 노드가 사라졌으면 선택을 푼다. 그리는 중에 상태를 바꾸지 않고 그린 뒤에 푼다.
  useEffect(() => {
    if (picked && !sel) setPicked((cur) => (cur === picked ? null : cur));
  }, [picked, sel]);
  const choose = (id: string, toggle: boolean) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const { origin, removed } = node;
    setPicked((cur) => (toggle && cur?.id === id ? null : { id, origin, removed }));
  };
  const pick = (id: string) => choose(id, true);
  // 선택과 보여 주기는 따로: 고르기만 하는 곳(그래프·타임라인)은 화면을 옮기지 않고, 할 일 줄처럼 "그 노드로 가기"인 곳만
  // 보여 달라고 요청한다. 요청마다 번호가 달라서 같은 노드를 다시 눌러도 다시 넘긴다.
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const goTo = (id: string) => {
    choose(id, false);
    setReveal((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };

  return (
    <div class="mm">
      <Header data={data} controls={controls} selected={selected} onGoTo={goTo} />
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
          <Graph nodes={nodes} selected={selected} reveal={reveal} onPick={pick} />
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

/** 할 일 줄에 한 번에 보이는 노드 수. 나머지는 "+N"으로 줄인다. */
const ATTENTION_MAX = 4;

function Header({ data, controls, selected, onGoTo }: { data: MapData; controls: Controls; selected: string | null; onGoTo: (id: string) => void }) {
  const live = data.nodes.filter((n) => n.status !== "removed");
  const byPhase = new Map<Phase, MapNode[]>();
  for (const n of live) {
    const p = phaseIn(n);
    byPhase.set(p, [...(byPhase.get(p) ?? []), n]);
  }
  const count = (p: Phase) => byPhase.get(p)?.length ?? 0;
  const attention = ATTENTION.flatMap((p) => (byPhase.get(p) ?? []).map((n) => ({ n, p })));
  const cost = data.nodes.flatMap((n) => n.segments).reduce((a, s) => a + (s.costUsd ?? 0), 0);
  const stats: [string, string, string?][] = [];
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
      {controls.message && <p class="mm-stale" role="status">{controls.message}</p>}
      <div class="mm-progress">
        <div class="mm-progress-top">
          <b>
            {count("done")} of {live.length} done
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
          {PROGRESS.filter((p) => p !== "done" && count(p)).map((p) => (
            <li class={`p-${p}`}>
              <i />
              {count(p)} {PHASE_LABEL[p]}
            </li>
          ))}
        </ul>
      </div>
      {attention.length > 0 && (
        <div class="mm-todo">
          <span class="mm-todo-head">Needs attention</span>
          {attention.slice(0, ATTENTION_MAX).map(({ n, p }) => (
            <button class={`mm-todo-item p-${p}${selected === n.id ? " sel" : ""}`} onClick={() => onGoTo(n.id)} title={`${n.id}: ${PHASE_LABEL[p]}`}>
              <i />
              <span class="mm-todo-name">{n.title ?? n.id}</span>
              <span class="mm-todo-why">{p === "failed" ? "failed" : `waiting for ${n.owner ?? "agent"}`}</span>
            </button>
          ))}
          {attention.length > ATTENTION_MAX && <span class="mm-muted mm-small">+{attention.length - ATTENTION_MAX} more</span>}
        </div>
      )}
    </header>
  );
}

const layoutFor = (nodes: MapNode[], direction: Direction) => {
  // 같은 층 안에서는 먼저 시작한 노드가 앞에 오게, 시작 시각 순으로 넘긴다.
  const t = (n: MapNode) => n.segments[0]?.start ?? Infinity;
  const ordered = nodes.map((n, i) => ({ n, i })).sort((a, b) => t(a.n) - t(b.n) || a.i - b.i);
  return layout(
    ordered.map(({ n }) => ({ id: n.id, needs: n.needs })),
    { nodeWidth: NODE_W[direction], nodeHeight: NODE_H, layerGap: LAYER_GAP[direction], siblingGap: 12, pad: 12, direction },
  );
};

/** 옆으로 쌓은 그래프를 이만큼까지는 줄여서라도 그대로 쓴다: 흐름은 왼쪽 → 오른쪽이 읽기 쉽다. */
const KEEP_RIGHT_SCALE = 0.8;

/**
 * 폭에 맞는 방향: 옆으로(right) 쌓은 그래프가 조금만 줄여도 들어오면 그대로, 아니면 위에서 아래로(down) 쌓은 쪽이
 * 덜 줄여도 되면 그쪽을 쓴다. 사이드 패널처럼 좁은 화면에서 층이 많은 그래프가 잘리지 않게.
 */
export function pickDirection(avail: number, right: Pick<Layout, "width">, down: Pick<Layout, "width">): Direction {
  if (avail <= 0 || right.width * KEEP_RIGHT_SCALE <= avail) return "right";
  return down.width < right.width ? "down" : "right";
}

function Graph({ nodes, selected, reveal, onPick }: { nodes: MapNode[]; selected: string | null; reveal: Reveal | null; onPick: (id: string) => void }) {
  // 모양(노드와 의존)이 같으면 배치를 다시 계산하지 않는다: 상태만 바뀌는 새로 고침에 노드가 움직이지 않게.
  const shape = nodes.map((n) => `${n.id}<${n.needs.join(",")}`).join("|");
  const lays = useMemo(() => ({ right: layoutFor(nodes, "right"), down: layoutFor(nodes, "down") }), [shape]);
  // 맞춤: 가로 폭에 그래프 전체가 들어오게 줄인다 (흐름이 한눈에 보이게).
  const [box, avail, settled] = useWidth<HTMLDivElement>();
  const [fit, setFit] = useState(true);
  const direction = pickDirection(avail, lays.right, lays.down);
  const lay = lays[direction];
  // 방향이 바뀐 그림에서는 노드 이동 애니메이션을 끈다: 넘길 자리가 움직이는 중이지 않게. 버튼은 그대로 두어 키보드 포커스가 남는다.
  // 애니메이션은 같은 방향 안에서 노드가 옮겨 갈 때만 (그래프 수정으로 모양이 바뀔 때).
  const settledDirection = useRef(direction);
  const turned = settledDirection.current !== direction;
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
  // 요청한 노드는 최종 폭에서 한 번만 보여 준다. 방향 전환으로 키보드 포커스가 화면 밖으로
  // 밀릴 때도 같은 스크롤을 쓴다. 타임라인에서 선택만 바꿨을 때는 이동하지 않는다.
  const revealed = useRef(0);
  useEffect(() => {
    if (!settled()) return;
    settledDirection.current = direction;
    let target: HTMLElement | null | undefined;
    if (reveal && revealed.current !== reveal.seq) {
      revealed.current = reveal.seq;
      target = box.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(reveal.id)}"]`);
    } else if (turned) {
      target = box.current?.querySelector<HTMLElement>("[data-node]:focus-visible");
    }
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [reveal, avail, direction]);

  return (
    <div class={`mm-scroll d-${direction}`} ref={box}>
      {room < 1 && (
        <button class="mm-btn mm-fit" onClick={() => setFit(!fit)} title={fit ? "Show at full size" : "Fit the graph to the width"}>
          {fit ? "100%" : "Fit"}
        </button>
      )}
      <div class="mm-sizer" style={{ width: lay.width * scale, height: lay.height * scale }}>
      <div class={`mm-canvas${turned ? " turned" : ""}`} style={{ width: lay.width, height: lay.height, transform: scale < 1 ? `scale(${scale})` : undefined }}>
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
          const p = phaseIn(n);
          return (
            <button
              key={n.id}
              data-node={n.id}
              class={`mm-node k-${n.kind} s-${n.status} p-${p}${n.origin > 0 ? " added" : ""}${selected === n.id ? " sel" : ""}${near && !near.has(n.id) ? " dim" : ""}`}
              style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: NODE_W[direction], height: NODE_H }}
              onClick={() => onPick(n.id)}
              title={n.title ? `${n.title} (${n.id})\n${n.text}` : n.text}
            >
              <span class="mm-node-top">
                <span class="mm-dot" />
                <span class={`mm-node-title${n.title ? "" : " mm-mono"}`}>{n.title ?? n.id}</span>
              </span>
              <span class="mm-node-meta">
                <span class="mm-state">{PHASE_SHORT[p]}{tries > 1 ? ` · ${tries} tries` : ""}</span>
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

function Timeline({ nodes, data, selected, onPick }: { nodes: MapNode[]; data: MapData; selected: string | null; onPick: (id: string) => void }) {
  const span = Math.max(data.duration, 1);
  const rows = [...nodes].sort((a, b) => (a.segments[0]?.start ?? 1e9) - (b.segments[0]?.start ?? 1e9) || a.id.localeCompare(b.id));
  // 눈금 수는 축 폭에 맞춘다: 좁은 사이드 패널에서 글자가 겹치지 않게.
  const [axis, axisWidth] = useWidth<HTMLDivElement>();
  const ticks = ticksFor(span, axisWidth);
  const pct = (t: number) => `${(Math.min(t, span) / span) * 100}%`;

  return (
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
      {rows.map((n) => (
        <button type="button" key={n.id} aria-pressed={selected === n.id} class={`mm-tl-row${selected === n.id ? " sel" : ""}${n.status === "removed" ? " gone" : ""}`} onClick={() => onPick(n.id)}>
          <span class="mm-tl-label" title={n.id}>
            {n.title ?? n.id}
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
        <span class={`mm-chip p-${phaseIn(n)}`}>{statusLabel(n)}</span>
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
