import type { MapData } from "@mshr/core";
import { blockingPaths } from "@mshr/core/phase";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Detail } from "./detail.js";
import { focusTask, phaseIn, selectionIn, targetOf, useWidth, type Controls, type Reveal, type Selection } from "./format.js";
import { Graph, type Zoom } from "./graph.js";
import { Empty, Header } from "./header.js";
import { Icon } from "./icons.js";
import { Overview } from "./overview.js";
import { Timeline } from "./timeline.js";

export { selectionIn, targetOf, type Controls } from "./format.js";
export { pickDirection } from "./graph.js";
export { tickLabel, ticksFor } from "./timeline.js";

const views = ["Overview", "Graph", "Timeline"] as const;
type View = typeof views[number];

function App({ data, controls }: { data: MapData; controls: Controls }) {
  const [picked, setPicked] = useState<Selection | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [view, setView] = useState<View>(() => window.innerWidth < 900 ? "Overview" : "Graph");
  const [zoom, setZoom] = useState<Zoom>(1);
  const [main, width] = useWidth<HTMLDivElement>();
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const nodes = useMemo(() => data.nodes.filter((n) => showRemoved || n.status !== "removed"), [data, showRemoved]);
  const paths = useMemo(() => blockingPaths(nodes.map((n) => n.phase ? n : { ...n, phase: phaseIn(n) })), [nodes]);
  const sel = selectionIn(nodes, picked);
  const selected = sel?.id ?? null;
  useEffect(() => {
    if (picked && !sel) setPicked((cur) => (cur === picked ? null : cur));
  }, [picked, sel]);

  const choose = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const { origin, removed } = node;
    setPicked({ id, origin, removed });
  };
  const close = () => {
    setPicked(null);
    const target = trigger.current?.isConnected ? trigger.current : main.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    focusTask(target);
  };
  const pick = (id: string) => {
    trigger.current = document.activeElement as HTMLElement;
    if (selected === id) setPicked(null);
    else choose(id);
  };
  const goTo = (id: string) => {
    trigger.current = document.activeElement as HTMLElement;
    choose(id);
    setView("Graph");
    setReveal((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };
  const shared = { nodes, selected, onPick: pick };
  return (
    <div class={`mm${sel ? " has-selection" : ""}`}>
      <Header data={data} controls={controls} selected={selected} paths={paths} onGoTo={goTo} overview={view === "Overview"} />
      <div class="mm-switch">
        <nav aria-label="Run views">
          {views.map((v) => (
            <button key={v} aria-pressed={v === view} onClick={() => { setView(v); setReveal(null); }}>
              <Icon name={v} />{v}
            </button>
          ))}
        </nav>
        {data.nodes.some((n) => n.status === "removed") && (
          <label class="mm-toggle">
            <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.currentTarget.checked)} />
            Show removed
          </label>
        )}
      </div>
      <div ref={main} class={`mm-main${sel ? " has-detail" : ""}`} onKeyDown={(event) => {
        if (!sel || (event.target as HTMLElement).closest("dialog")) return;
        if (event.key === "Escape") close();
        if (event.key === "Enter" && event.altKey) {
          event.preventDefault();
          main.current?.querySelector<HTMLButtonElement>(".mm-preview")?.click();
          main.current?.querySelector<HTMLElement>("aside.mm-detail h2")?.focus();
        }
      }}>
        <section class="mm-card mm-view" aria-label={view}>
          {!nodes.length ? <p class="mm-empty">No visible tasks</p>
            : view === "Overview" ? <Overview {...shared} data={data} paths={paths} />
            : view === "Graph" ? <Graph {...shared} paths={paths} reveal={reveal} fullWidth={width} zoom={zoom} setZoom={setZoom} />
            : <Timeline {...shared} data={data} />}
        </section>
        {sel && <Detail node={sel} visibleNodes={nodes} data={data} paths={paths} onClose={close} onSelect={choose} />}
      </div>
    </div>
  );
}

/** 같은 계획을 갱신할 때는 선택·보기·스크롤 상태를 유지한다. */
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
