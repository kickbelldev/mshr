import type { MapData, MapNode } from "@mshr/core";
import { descendants } from "@mshr/core/phase";
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { agentName, handler, kindLabel, latestAddition, noteOf, phaseClass, phaseIn, secs, shortStatus, showTaskId, took, triesOf, useWidth, type Paths, type Reveal, type Spot, type Task } from "./format.js";
import { unitsOf } from "./groups.js";
import { layout, type Direction, type Edge, type Layout } from "./layout.js";
import { Minimap } from "./minimap.js";
import { GraphMotion } from "./motion.js";
import { ColumnKind, Kind, StatusIcon } from "./icons.js";
import { CARD_W, reasonOf, sizeUnit, type Cell } from "./size.js";
import { say } from "./words.js";

const LAYER_GAP: Record<Direction, number> = { right: 36, down: 28 };
const MAX_SCALE = 1.6;
const MIN_AUTO_SCALE = 0.9; // 13px node titles remain at least 11.7px.

export const layoutFor = (cells: Cell[], direction: Direction, lay = layout) =>
  lay(cells, { nodeWidth: CARD_W, nodeHeight: 50, layerGap: LAYER_GAP[direction], siblingGap: 14, pad: 20, direction });

/** 칸으로 들어가는 선의 상태. live: 도는 작업으로 간다. next: 아직 하지 않은 작업으로 간다. */
export function toneTo(tasks: Task[]): "plain" | "live" | "next" {
  if (tasks.some((n) => !n.asking && phaseIn(n) === "working")) return "live";
  return tasks.every((n) => !n.asking && phaseIn(n) === "pending") ? "next" : "plain";
}

/** 화면 폭에 가까운 그래프는 일부를 스크롤하더라도 좌우 방향을 유지한다. */
const KEEP_RIGHT_SCALE = 0.8;
/** 옆으로 놓고 보던 그래프에 작업이 늘 때는 더 넘쳐도 방향을 지킨다. 하나 추가됐다고 전체가 돌아가지 않게. */
const STAY_RIGHT_SCALE = 0.6;

/**
 * 폭에 맞는 방향: 옆으로(right) 쌓은 그래프가 화면 폭에 가까우면 그대로, 위에서 아래로(down) 쌓은 쪽이
 * 덜 줄여도 되면 그쪽을 쓴다. 사이드 패널처럼 좁은 화면에서 층이 많은 그래프가 잘리지 않게.
 * current: 같은 폭에서 지금 보고 있는 방향.
 */
export function pickDirection(avail: number, right: Pick<Layout, "width">, down: Pick<Layout, "width">, current?: Direction): Direction {
  if (avail <= 0 || right.width * (current === "right" ? STAY_RIGHT_SCALE : KEEP_RIGHT_SCALE) <= avail) return "right";
  return down.width < right.width ? "down" : "right";
}

/** auto: 처음 배율. 폭에 맞추되 제목이 읽히는 데까지만 줄인다. fit: 사용자가 고른 맞춤. 아무리 길어도 전체 폭이 보이게 줄인다. */
export type Zoom = number | "auto" | "fit";
interface GraphProps {
  active: boolean;
  data: MapData;
  nodes: MapNode[];
  selected: string | null;
  spot: Spot | null;
  setSpot: (spot: Spot | null) => void;
  lit: Set<string> | null;
  reveal: Reveal | null;
  onPick: (id: string) => void;
  fullWidth: number;
  paths: Paths;
  zoom: Zoom;
  setZoom: (value: Zoom) => void;
}

function FindNode({ nodes, selected, onFind }: Pick<GraphProps, "nodes" | "selected"> & { onFind: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => term
    ? nodes.filter((n) => n.id.toLowerCase().includes(term) || n.title?.toLowerCase().includes(term))
    : [], [nodes, term]);
  const index = matches.findIndex((n) => n.id === selected);
  const step = (back: boolean) => {
    if (!matches.length) return;
    const next = index < 0 ? (back ? matches.length - 1 : 0)
      : (index + (back ? -1 : 1) + matches.length) % matches.length;
    onFind(matches[next]!.id);
  };
  return (
    <div class="mm-find" role="search" aria-label={say("Graph nodes")}>
      <input type="search" aria-label={say("Find node")} placeholder={say("Find node")} value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Enter" && !e.altKey) {
            e.preventDefault();
            step(e.shiftKey);
          } else if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }
        }} />
      <span role="status">{term && (index >= 0 ? say("{at} of {n}", { at: index + 1, n: matches.length })
        : matches.length === 1 ? say("{n} match", { n: 1 }) : say("{n} matches", { n: matches.length }))}</span>
      {term && <>
        <button aria-label={say("Previous match")} title={say("Previous match (Shift+Enter)")} disabled={!matches.length} onClick={() => step(true)}>‹</button>
        <button aria-label={say("Next match")} title={say("Next match (Enter)")} disabled={!matches.length} onClick={() => step(false)}>›</button>
      </>}
    </div>
  );
}

/** 작업을 추가하거나 지운 그래프 수정을 골라 그때 바뀐 작업을 본다. */
function Edits({ data, spot, setSpot }: Pick<GraphProps, "data" | "spot" | "setSpot">) {
  const edits = data.patches.map((p, i) => ({ ...p, n: i + 1 })).filter((p) => p.added.length || p.removed.length).reverse();
  if (!edits.length) return null;
  return (
    <select class="mm-select mm-edits" aria-label={say("Graph edits")} title={say("Show what a graph edit changed")} value={spot && "edit" in spot ? spot.edit : ""}
      onChange={(e) => setSpot(e.currentTarget.value ? { edit: Number(e.currentTarget.value) } : null)}>
      <option value="">{say("Edits")} · {edits.length}</option>
      {edits.map((p) => (
        <option key={p.n} value={p.n}>
          {[`${secs(p.t)}:`, p.added.length && `+${p.added.length}`, p.removed.length && `−${p.removed.length}`].filter(Boolean).join(" ")}
        </option>
      ))}
    </select>
  );
}

/** 일반 선택은 직접 연결과 차단 원인만, 경로 모드는 선택을 지나는 모든 의존 관계를 표시한다. */
export function highlight(nodes: MapNode[], selected: string, paths: Paths, trace: boolean) {
  const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
  const roots = paths.get(selected);
  const upstream = new Set<string>();
  const pending = [selected];
  while (pending.length) {
    const id = pending.pop()!;
    if (upstream.has(id)) continue;
    upstream.add(id);
    for (const dep of byId[id]?.needs ?? []) {
      if (trace || (roots && (paths.has(dep) || roots.has(dep)))) pending.push(dep);
    }
  }

  if (trace) {
    const downstream = descendants({ nodes: byId }, [selected]);
    // 선행 → 후속으로 바로 가는 간선은 양 끝이 강조돼도 선택 노드를 거치지 않는다.
    return {
      visible: new Set([...upstream, ...downstream]),
      hot: (from: string, to: string) => upstream.has(to) || downstream.has(from),
    };
  }

  for (const [id, causes] of paths) if (causes.has(selected)) upstream.add(id);
  const visible = new Set([...upstream, ...byId[selected]!.needs]);
  for (const node of nodes) if (node.needs.includes(selected)) visible.add(node.id);
  return {
    visible,
    hot: (from: string, to: string) => from === selected || to === selected || (upstream.has(from) && upstream.has(to)),
  };
}

/** 배경을 마우스로 끌면 지도를 옮긴다. 터치와 스크롤은 브라우저가 이미 해 준다. */
function startPan(event: JSX.TargetedPointerEvent<HTMLDivElement>) {
  const el = event.currentTarget;
  if (event.pointerType !== "mouse" || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
  const box = el.getBoundingClientRect();
  if (event.clientX - box.left >= el.clientWidth || event.clientY - box.top >= el.clientHeight) return; // 스크롤바
  event.preventDefault();
  let { clientX: x, clientY: y } = event;
  const move = (e: PointerEvent) => {
    el.scrollBy(x - e.clientX, y - e.clientY);
    x = e.clientX;
    y = e.clientY;
  };
  const stop = () => {
    el.classList.remove("panning");
    el.removeEventListener("pointermove", move);
  };
  el.setPointerCapture(event.pointerId);
  el.classList.add("panning");
  el.addEventListener("pointermove", move);
  el.addEventListener("lostpointercapture", stop, { once: true });
}

export function Graph({ active, data, nodes, selected, spot, setSpot, lit, reveal, onPick, fullWidth, paths, zoom, setZoom }: GraphProps) {
  // 모양(작업과 의존)이 같으면 묶음을 다시 나누지 않는다: 상태만 바뀌는 새로 고침에 칸이 움직이지 않게.
  const shape = nodes.map((n) => `${n.id}<${n.needs.join(",")}`).join("|");
  const groups = useMemo(() => unitsOf(nodes).map((u) => ({ ...u, rows: u.rows.map((row) => row.map((n) => n.id)) })), [shape]);
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const cells = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return groups.map((u) => sizeUnit({ ...u, rows: u.rows.map((row) => row.map((id) => byId.get(id)!)) }, !!unfolded[u.id], selected));
  }, [groups, nodes, unfolded, selected]);
  const cellOf = useMemo(() => new Map(cells.flatMap((c) => c.rows.flat().map((n) => [n.id, c.id] as const))), [cells]);
  const sizes = cells.map((c) => `${c.id}:${c.width}x${c.height}`).join("|");

  // 상세 패널을 열어도 방향이 바뀌지 않게 본문 전체 폭으로 판단한다.
  const [box, avail, settled, measure] = useWidth<HTMLDivElement>();
  const right = useMemo(() => layoutFor(cells, "right"), [shape, sizes]);
  const down = useMemo(() => layoutFor(cells, "down"), [shape, sizes]);
  const shownIn = useRef<{ width: number; direction?: Direction }>({ width: 0 });
  const direction = pickDirection(fullWidth, right, down, shownIn.current.width === fullWidth ? shownIn.current.direction : undefined);
  // 폭을 아직 모르거나 숨긴 동안의 방향은 사용자가 본 것이 아니다.
  if (fullWidth > 0) shownIn.current = { width: fullWidth, direction };
  const lay = direction === "right" ? right : down;
  const fitted = Math.min(1, (avail || lay.width) / lay.width);
  const scale = zoom === "fit" ? fitted : zoom === "auto" ? Math.max(MIN_AUTO_SCALE, fitted) : zoom;
  const minScale = Math.min(0.4, fitted);
  const changeZoom = (delta: number) => setZoom(Math.min(MAX_SCALE, Math.max(minScale, Math.round((scale + delta) * 100) / 100)));

  const [focusPath, setFocusPath] = useState(false);
  const path = useMemo(() => selected && !lit ? highlight(nodes, selected, paths, focusPath) : null,
    [selected, nodes, paths, focusPath, lit]);
  const visible = lit ?? path?.visible;
  // 칸 사이 간선 하나가 여러 의존을 대신한다. 그중 하나라도 강조할 의존이면 강조한다.
  const hot = useMemo(() => {
    const found = new Set<string>();
    if (path) for (const n of nodes) for (const dep of n.needs) if (path.hot(dep, n.id)) found.add(`${cellOf.get(dep)}>${cellOf.get(n.id)}`);
    return found;
  }, [path, nodes, cellOf]);
  const isHot = (e: Edge) => hot.has(`${e.from}>${e.to}`);
  const tones = useMemo(() => new Map(cells.map((c) => [c.id, toneTo(c.rows.flat())])), [cells]);
  const toneOf = (e: Edge) => (!visible ? tones.get(e.to)! : isHot(e) ? "hot" : "dim");
  const front = (e: Edge) => Number(toneOf(e) === "hot" || toneOf(e) === "live");
  // 다른 선에 가리지 않게 강조한 선과 도는 작업으로 가는 선을 마지막에 그린다.
  const edges = [...lay.edges].sort((a, b) => front(a) - front(b));

  // 숨긴 탭의 폭은 0이다. 다시 표시한 뒤 실제 폭이 확정될 때까지 마지막 위치를 보존한다.
  const revealed = useRef(0);
  const viewport = useRef({ left: 0, top: 0 });
  const paused = useRef(false);
  const remember = () => {
    const el = box.current;
    if (el?.clientWidth && !paused.current) viewport.current = { left: el.scrollLeft, top: el.scrollTop };
  };
  // scroll 이벤트는 다음 프레임에 온다. 그 전에 갱신이 그려져도 보던 자리를 알도록, DOM이 바뀌기 전인 지금 읽는다.
  remember();
  const measured = useRef(false);
  const previous = useRef({ lay, selected, scale, lit, direction: undefined as Direction | undefined });
  // 배치가 바뀌면 옛 자리에서 새 자리로 움직인다. 작업이 늘어 쌓는 방향이 바뀔 때도 그렇다. 처음 열 때만 바로 그린다.
  // 폭을 알기 전에 그린 배치는 사용자가 본 것이 아니므로 거기서 움직여 오지 않는다.
  const motion = useRef<GraphMotion>();
  const seen = useRef(false);
  motion.current ??= new GraphMotion();
  const moving = active && seen.current && !paused.current && lay !== previous.current.lay;
  const before = moving && box.current ? motion.current.before(box.current, previous.current.lay, lay, previous.current.scale) : undefined;
  useLayoutEffect(() => {
    if (!active) {
      paused.current = true;
      return;
    }
    const el = box.current;
    if (!el) return;
    if (!settled()) {
      // 화면에 그리기 전에 바로 다시 잰다. 다시 잰 폭으로도 맞지 않으면 되풀이하지 않고 크기 변화 알림에 맡긴다.
      if (!measured.current) {
        measured.current = true;
        measure();
      }
      return;
    }
    measured.current = false;
    const last = previous.current;
    const show = (target?: Element | null) => target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const same = selected === last.selected && lit === last.lit && scale === last.scale;
    if (reveal && revealed.current !== reveal.seq) {
      revealed.current = reveal.seq;
      const target = el.querySelector<HTMLElement>(`[data-node="${CSS.escape(reveal.id)}"]`);
      target?.focus({ preventScroll: true });
      show(target);
    } else if (paused.current && same && lay === last.lay) {
      el.scrollTo(viewport.current.left, viewport.current.top);
    } else if (direction !== last.direction) {
      // 처음 열었거나 방향이 바뀌었다: 이전 위치는 뜻이 없으니 선택한 작업이나 그래프가 시작하는 곳에서 본다.
      const start = el.querySelector("[data-node].sel") ?? el.querySelector(`[data-node="${CSS.escape(cells[0]!.id)}"]`);
      start?.scrollIntoView({ block: "nearest", inline: "center" });
    } else if (same && lay !== last.lay) {
      keepInPlace(el, last.lay, lay, scale, viewport.current);
    } else if (lit && lit !== last.lit) {
      show(el.querySelector("[data-node]:not(.dim)"));
    } else if (!lit) {
      show(el.querySelector("[data-node]:focus-visible") ?? el.querySelector("[data-node].sel"));
    }
    paused.current = false;
    if (lay !== last.lay) {
      if (before) motion.current!.play(el, lay, scale, before);
      else motion.current!.stop(el, lay);
    }
    viewport.current = { left: el.scrollLeft, top: el.scrollTop };
    previous.current = { lay, selected, scale, lit, direction };
  }, [active, reveal, avail, lay, scale, selected, lit]);
  useLayoutEffect(() => {
    seen.current ||= fullWidth > 0;
  }, [fullWidth]);

  // Ctrl/⌘+휠(트랙패드 확대 동작 포함)로 확대한다. 막지 않으면 브라우저가 페이지를 확대한다.
  const zoomBy = useRef(changeZoom);
  zoomBy.current = changeZoom;
  useLayoutEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy.current(Math.max(-0.1, Math.min(0.1, -e.deltaY / 200)));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const added = latestAddition(data);
  const task = { data, selected, visible, onPick };
  return (
    <>
      <div class="mm-toolbar">
        <FindNode nodes={nodes} selected={selected} onFind={(id) => {
          if (id !== selected) onPick(id);
          else box.current?.querySelector<HTMLElement>("[data-node].sel")?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }} />
        <Edits data={data} spot={spot} setSpot={setSpot} />
        {selected && <button class="mm-path-focus" aria-pressed={focusPath} title={say("Trace all dependencies and dependents")}
          onClick={() => { setSpot(null); setFocusPath(!focusPath); }}>{say("Focus path")}</button>}
        <div class="mm-corner">
          <Minimap scroll={box} active={active} layout={lay} scale={scale} selected={selected && cellOf.get(selected)!} />
          <div class="mm-zoom" role="group" aria-label={say("Graph zoom")}>
            <button aria-label={say("Zoom out")} disabled={scale <= minScale} onClick={() => changeZoom(-0.1)}>−</button>
            <button title={say("Reset zoom")} onClick={() => setZoom(1)}>{scale < 0.01 ? "<1" : Math.round(scale * 100)}%</button>
            <button aria-label={say("Zoom in")} disabled={scale >= MAX_SCALE} onClick={() => changeZoom(0.1)}>+</button>
            <button disabled={!avail} title={say("Fit graph to width")} aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")}>{say("Fit")}</button>
          </div>
        </div>
      </div>
      <div class={`mm-scroll d-${direction}`} ref={box} onPointerDown={startPan} onScroll={remember}>
        <div class="mm-sizer" style={{ width: lay.width * scale, height: lay.height * scale }}>
          <div class="mm-canvas" style={{ width: lay.width, height: lay.height, transform: scale !== 1 ? `scale(${scale})` : undefined }}>
            <svg class="mm-edges" width={lay.width} height={lay.height} aria-hidden="true">
              <defs>{["plain", "next", "live", "hot", "dim"].map((tone) => (
                <marker key={tone} id={`mm-end-${tone}`} class={`mm-end ${tone}`} viewBox="0 0 6 6"
                  refX={3} refY={3} markerWidth={6} markerHeight={6} markerUnits="userSpaceOnUse">
                  <circle cx="3" cy="3" r="2.5" />
                </marker>
              ))}</defs>
              {edges.map((e) => (
                <path key={`${e.from}>${e.to}`} data-edge={`${e.from}>${e.to}`} d={e.d} marker-end={`url(#mm-end-${toneOf(e)})`} class={toneOf(e)} />
              ))}
            </svg>
            <div class="mm-leaving" aria-hidden="true" inert><svg class="mm-edges" width={lay.width} height={lay.height} /></div>
            {cells.map((c) => {
              const b = lay.boxes.get(c.id)!;
              const style = { transform: `translate(${b.x}px, ${b.y}px)`, width: b.width, height: b.height };
              return c.rows.length === 1
                ? <Card key={c.id} {...task} node={c.rows[0]![0]!} big={c.big} added={added} style={style} />
                : <Table key={c.id} {...task} cell={c} added={added} style={style} open={!!unfolded[c.id]}
                    onToggle={() => setUnfolded({ ...unfolded, [c.id]: !unfolded[c.id] })} />;
            })}
          </div>
        </div>
      </div>
    </>
  );
}

/** 작업이 추가돼 배치가 바뀌어도 보고 있던 칸은 화면의 같은 자리에 둔다. */
function keepInPlace(el: HTMLElement, before: Layout, after: Layout, scale: number, at: { left: number; top: number }) {
  const x = (at.left + el.clientWidth / 2) / scale;
  const y = (at.top + el.clientHeight / 2) / scale;
  let shift: [number, number] | undefined;
  let nearest = Infinity;
  for (const [id, a] of before.boxes) {
    const b = after.boxes.get(id);
    const distance = Math.hypot(Math.max(a.x - x, 0, x - a.x - a.width), Math.max(a.y - y, 0, y - a.y - a.height));
    if (!b || distance >= nearest) continue;
    nearest = distance;
    shift = [b.x - a.x, b.y - a.y];
  }
  if (shift) el.scrollTo(at.left + shift[0] * scale, at.top + shift[1] * scale);
}

interface TaskProps {
  data: MapData;
  selected: string | null;
  visible?: Set<string>;
  onPick: (id: string) => void;
}

/** 카드와 표의 칸이 같이 쓰는 버튼 속성: 이름, 선택, 단계. */
function taskButton({ data, selected, visible, onPick }: TaskProps, n: MapNode, look: string) {
  const tries = triesOf(n);
  const state = [shortStatus(n), phaseIn(n) === "working" && took(n, data.duration), tries > 1 && say("{n} tries", { n: tries })].filter(Boolean).join(" · ");
  const label = [kindLabel(n), handler(n), n.title ?? n.id, state].filter(Boolean).join(" · ");
  return {
    note: noteOf(n, data.duration),
    button: {
      "data-node": n.id,
      "aria-label": label,
      "aria-pressed": selected === n.id,
      class: `${look} k-${n.kind} s-${n.status} ${phaseClass(n)}${selected === n.id ? " sel" : ""}${visible && !visible.has(n.id) ? " dim" : ""}`,
      onClick: () => onPick(n.id),
      title: `${label}${showTaskId(n) ? ` (${n.id})` : ""}\n${n.text}`,
    },
  };
}

type Placed = TaskProps & { added: number; style: JSX.CSSProperties };

/** 크기가 상태를 말한다: 끝났거나 아직 차례가 아니면 제목 한 줄이고, 도는 것, 답할 것, 실패한 것(big)만 크다. */
function Card({ node: n, big, added, style, ...task }: Placed & { node: Task; big?: true }) {
  const { note, button } = taskButton(task, n, big ? "mm-node big" : "mm-node");
  const why = reasonOf(n);
  const by = agentName(n);
  return (
    <button {...button} data-cell={n.id} style={style}>
      <span class="mm-node-head">
        <Kind node={n} size={big ? 18 : 16} />
        <span class={`mm-node-title${n.title ? "" : " mm-mono"}`}>{n.title ?? n.id}</span>
        <StatusIcon node={n} />
      </span>
      {big && (why ? <span class="mm-node-why">{why}</span> : <span class="mm-node-about">
        {by && <span class="mm-by">{by}</span>}
        <span class="mm-state">{note}</span>
      </span>)}
      {added > 0 && n.origin === added && <span class="mm-new">{say("new")}</span>}
    </button>
  );
}

function Table({ cell: c, added, style, open, onToggle, ...task }: Placed & { cell: Cell; open: boolean; onToggle: () => void }) {
  const { rows, labels, shown } = c;
  const isNew = (row: MapNode[]) => added > 0 && row.every((n) => n.origin === added);
  const allNew = rows.every(isNew);
  const columns = [labels && `${c.labelWidth}px`, ...c.columnWidths.map((w) => `${w}px`)].filter(Boolean).join(" ");
  const n = rows.length;
  const { kind } = rows[0]![0]!;
  const name = rows[0]!.length > 1 ? say("{n} parallel branches", { n }) : kind === "agent" ? say("{n} parallel agents", { n })
    : kind === "approval" ? say("{n} parallel approvals", { n }) : say("{n} parallel tasks", { n });
  return (
    <div class={`mm-group-box${task.visible && !rows.flat().some((n) => task.visible!.has(n.id)) ? " dim" : ""}`} role="group" aria-label={name} data-cell={c.id} style={style}>
      <div class="mm-group-row mm-group-head" style={{ gridTemplateColumns: columns }}>
        {labels ? <>
          <b title={name}>×{rows.length}</b>
          {labels.columns.map((label, i) => {
            const column = rows.map((row) => row[i]!);
            return <span key={column[0]!.id} class="mm-group-column"><ColumnKind nodes={column} /><span title={label}>{label}</span></span>;
          })}
        </> : <b class="mm-group-name">{name}</b>}
        {allNew && <span class="mm-new">{say("new")}</span>}
      </div>
      {shown.map((i) => {
        const row = rows[i]!;
        return (
          <div key={row[0]!.id} class="mm-group-row" style={{ gridTemplateColumns: columns }}>
            {labels && <span class={`mm-group-label${!allNew && isNew(row) ? " is-new" : ""}`} title={labels.rows[i]}>{labels.rows[i]}</span>}
            {row.map((n) => {
              const { note, button } = taskButton(task, n, "mm-cell");
              return (
                <button key={n.id} {...button}>
                  <StatusIcon node={n} />
                  {!labels && <Kind node={n} />}
                  {!labels && <span class="mm-cell-title">{n.title ?? n.id}</span>}
                  {row.length === 1 && agentName(n) && <span class="mm-by">{agentName(n)}</span>}
                  {phaseIn(n) !== "pending" && <span class="mm-state">{note}</span>}
                </button>
              );
            })}
          </div>
        );
      })}
      {(open ? c.finished : rows.length - shown.length) > 0 && <button class="mm-group-fold" aria-expanded={open} onClick={onToggle}>
        {open ? say("Hide finished") : say("Show {n} finished", { n: rows.length - shown.length })}
      </button>}
    </div>
  );
}
