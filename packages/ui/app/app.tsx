import type { MapData } from "@mshr/core";
import { blockingPaths } from "@mshr/core/phase";
import { render } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Detail } from "./detail.js";
import { focusTask, phaseIn, selectionIn, targetOf, useWidth, withTaskLabels, type Controls, type Reveal, type Selection } from "./format.js";
import { Graph, type Zoom } from "./graph.js";
import { Empty, Header } from "./header.js";
import { Icon } from "./icons.js";
import { Overview } from "./overview.js";
import { Stages } from "./stages.js";
import { Timeline } from "./timeline.js";

export { selectionIn, targetOf, type Controls } from "./format.js";
export { pickDirection } from "./graph.js";
export { tickLabel, ticksFor } from "./timeline.js";

const views = ["Overview", "Graph", "Timeline"] as const;
const modes = ["Map", "Stages"] as const;
type View = typeof views[number];

function App({ data: source, controls }: { data: MapData; controls: Controls }) {
  const data = useMemo(() => withTaskLabels(source), [source]);
  const [picked, setPicked] = useState<Selection | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [view, setView] = useState<View>(() => window.innerWidth < 900 ? "Overview" : "Graph");
  const [mode, setMode] = useState<typeof modes[number]>("Map");
  const mapActive = view === "Graph" && mode === "Map";
  const [zoom, setZoom] = useState<Zoom>(() => window.innerWidth >= 900 ? "fit" : 1);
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
  // 상세 패널이 닫혀 행 높이와 열 수가 바뀐 뒤에 복귀 위치를 맞춘다.
  // 지도는 Graph가 배율과 뷰포트를 반영해 직접 이동한다.
  const restoreRow = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    restoreRow.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    restoreRow.current = null;
  }, [selected]);

  const close = () => {
    setPicked(null);
    const row = main.current?.querySelector<HTMLElement>('.mm-view:not([hidden]) [aria-pressed="true"]:is(.mm-node,.mm-row,.mm-tl-row,.mm-stage-item)');
    const target = row ?? (trigger.current?.isConnected ? trigger.current : null);
    const focused = focusTask(target);
    if (!mapActive) restoreRow.current = focused ?? null;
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
    setMode("Map");
    setReveal((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };
  const shared = { nodes, selected, onPick: pick };
  return (
    <div class={`mm${sel ? " has-selection" : ""}`}>
      <Header data={data} controls={controls} selected={selected} paths={paths} onGoTo={goTo} overview={view === "Overview"} />
      <div class="mm-switch">
        <nav aria-label="Run views">
          {views.map((v) => (
            <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>
              <Icon name={v} />{v}
            </button>
          ))}
        </nav>
        {view === "Graph" && <div class="mm-mode" role="group" aria-label="Graph display">
          {modes.map((m) => (
            <button key={m} aria-pressed={m === mode} onClick={() => setMode(m)}>{m}</button>
          ))}
        </div>}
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
        {/* Keep the map's search and viewport local to this plan, even between tabs. */}
        <section class="mm-card mm-view" aria-label="Graph" hidden={!mapActive}>
          {nodes.length ? <Graph {...shared} active={mapActive} paths={paths} reveal={reveal} fullWidth={width} zoom={zoom} setZoom={setZoom} />
            : <p class="mm-empty">No visible tasks</p>}
        </section>
        <Stages {...shared} active={view === "Graph" && mode === "Stages"} onReveal={goTo} />
        {view !== "Graph" && <section class="mm-card mm-view" aria-label={view}>
          {!nodes.length ? <p class="mm-empty">No visible tasks</p>
            : view === "Overview" ? <Overview {...shared} data={data} paths={paths} />
            : <Timeline {...shared} data={data} />}
        </section>}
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
