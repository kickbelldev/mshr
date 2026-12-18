import type { MapNode } from "@mshr/core";
import { descendants } from "@mshr/core/phase";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { handler, kindLabel, phaseIn, shortStatus, showTaskId, useWidth, type Paths, type Reveal } from "./format.js";
import { layout, type Direction, type Edge, type Layout } from "./layout.js";
import { Minimap } from "./minimap.js";
import { StatusIcon } from "./icons.js";

const NODE_W = 176;
const COMPACT_W = 144;
const NODE_H = 88;
const LAYER_GAP: Record<Direction, number> = { right: 32, down: 28 };
const MAX_SCALE = 1.6;
const MIN_FIT_SCALE = 0.83; // 14px node titles remain at least 11.6px.

const layoutFor = (nodes: MapNode[], direction: Direction, nodeWidth: number) =>
  layout(nodes, { nodeWidth, nodeHeight: NODE_H, layerGap: LAYER_GAP[direction], siblingGap: 12, pad: 12, direction });

/** 화면 폭에 가까운 그래프는 일부를 스크롤하더라도 좌우 방향을 유지한다. */
const KEEP_RIGHT_SCALE = 0.8;

/**
 * 폭에 맞는 방향: 옆으로(right) 쌓은 그래프가 화면 폭에 가까우면 그대로, 위에서 아래로(down) 쌓은 쪽이
 * 덜 줄여도 되면 그쪽을 쓴다. 사이드 패널처럼 좁은 화면에서 층이 많은 그래프가 잘리지 않게.
 */
export function pickDirection(avail: number, right: Pick<Layout, "width">, down: Pick<Layout, "width">): Direction {
  if (avail <= 0 || right.width * KEEP_RIGHT_SCALE <= avail) return "right";
  return down.width < right.width ? "down" : "right";
}

export type Zoom = number | "fit";
interface GraphProps {
  active: boolean;
  nodes: MapNode[];
  selected: string | null;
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
    <div class="mm-find" role="search" aria-label="Graph nodes">
      <input type="search" aria-label="Find node" placeholder="Find node" value={query}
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
      <span role="status">{term && (index >= 0 ? `${index + 1} of ${matches.length}`
        : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`)}</span>
      {term && <>
        <button aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => step(true)}>‹</button>
        <button aria-label="Next match" title="Next match (Enter)" disabled={!matches.length} onClick={() => step(false)}>›</button>
      </>}
    </div>
  );
}

/** 일반 선택은 직접 연결과 차단 원인만, 경로 모드는 선택을 지나는 모든 의존 관계를 표시한다. */
function highlight(nodes: MapNode[], selected: string, paths: Paths, trace: boolean) {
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
      hot: ({ from, to }: Edge) => upstream.has(to) || downstream.has(from),
    };
  }

  for (const [id, causes] of paths) if (causes.has(selected)) upstream.add(id);
  const visible = new Set([...upstream, ...byId[selected]!.needs]);
  for (const node of nodes) if (node.needs.includes(selected)) visible.add(node.id);
  return {
    visible,
    hot: ({ from, to }: Edge) => from === selected || to === selected || (upstream.has(from) && upstream.has(to)),
  };
}

export function Graph({ active, nodes, selected, reveal, onPick, fullWidth, paths, zoom, setZoom }: GraphProps) {
  // 모양(노드와 의존)이 같으면 배치를 다시 계산하지 않는다: 상태만 바뀌는 새로 고침에 노드가 움직이지 않게.
  const shape = nodes.map((n) => `${n.id}<${n.needs.join(",")}`).join("|");
  const ordered = useMemo(() => {
    const start = (n: MapNode) => n.segments[0]?.start ?? Infinity;
    return [...nodes].sort((a, b) => start(a) - start(b));
  }, [shape]);
  // 상세 패널을 열어도 방향이 바뀌지 않게 본문 전체 폭으로 판단한다.
  const [box, avail, settled] = useWidth<HTMLDivElement>();
  const right = useMemo(() => layoutFor(ordered, "right", NODE_W), [ordered]);
  const tryCompact = fullWidth >= 1100 && right.width * MIN_FIT_SCALE > fullWidth;
  const narrow = useMemo(() => tryCompact ? layoutFor(ordered, "right", COMPACT_W) : null, [ordered, tryCompact]);
  const compact = narrow && narrow.width * MIN_FIT_SCALE <= fullWidth ? narrow : null;
  const down = useMemo(() => layoutFor(ordered, "down", NODE_W), [ordered]);
  const direction = compact ? "right" : pickDirection(fullWidth, right, down);
  const lay = compact ?? (direction === "right" ? right : down);
  const nodeWidth = compact ? COMPACT_W : NODE_W;
  const scale = zoom === "fit" ? Math.max(MIN_FIT_SCALE, Math.min(1, (avail || lay.width) / lay.width)) : zoom;
  const minScale = Math.min(0.4, (avail || lay.width) / lay.width);
  const changeZoom = (delta: number) => setZoom(Math.min(MAX_SCALE, Math.max(minScale, Math.round((scale + delta) * 100) / 100)));
  const [focusPath, setFocusPath] = useState(false);
  const path = useMemo(() => selected ? highlight(nodes, selected, paths, focusPath) : null,
    [selected, nodes, paths, focusPath]);
  // 공유하는 선 위에 흐린 경로가 덧칠되지 않게 강조한 간선을 마지막에 그린다.
  const edges = useMemo(() => {
    if (!path) return lay.edges;
    const dim: Edge[] = [];
    const hot: Edge[] = [];
    for (const edge of lay.edges) (path.hot(edge) ? hot : dim).push(edge);
    return [...dim, ...hot];
  }, [lay, path]);

  // 숨긴 탭의 폭은 0이다. 다시 표시한 뒤 실제 폭이 확정될 때까지 마지막 위치를 보존한다.
  const revealed = useRef(0);
  const viewport = useRef({ left: 0, top: 0 });
  const paused = useRef(false);
  const previous = useRef({ lay, selected, scale });
  useLayoutEffect(() => {
    if (!active) {
      paused.current = true;
      return;
    }
    const el = box.current;
    if (!el || !settled()) return;
    const last = previous.current;
    let target: HTMLElement | null = null;
    if (reveal && revealed.current !== reveal.seq) {
      revealed.current = reveal.seq;
      target = el.querySelector(`[data-node="${CSS.escape(reveal.id)}"]`);
      target?.focus({ preventScroll: true });
    } else if (paused.current && selected === last.selected && lay === last.lay && scale === last.scale) {
      el.scrollTo(viewport.current.left, viewport.current.top);
    } else {
      target = el.querySelector<HTMLElement>("[data-node]:focus-visible") ?? el.querySelector("[data-node].sel");
    }
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    paused.current = false;
    previous.current = { lay, selected, scale };
  }, [active, reveal, avail, lay, scale, selected]);

  const agents = nodes.filter((n) => n.kind === "agent").length;
  return (
    <>
      <div class="mm-toolbar">
        <span>Task {nodes.length - agents} · Agent {agents}</span>
        <FindNode nodes={nodes} selected={selected} onFind={(id) => {
          if (id !== selected) onPick(id);
          else box.current?.querySelector<HTMLElement>(".mm-node.sel")?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }} />
        <Minimap scroll={box} active={active} layout={lay} scale={scale} selected={selected} nodeWidth={nodeWidth} nodeHeight={NODE_H} />
        <button class="mm-path-focus" aria-pressed={focusPath && !!selected} disabled={!selected}
          title={selected ? "Trace all dependencies and dependents" : "Select a node to trace its path"}
          onClick={() => setFocusPath(!focusPath)}>Focus path</button>
        <div class="mm-zoom" role="group" aria-label="Graph zoom">
          <button aria-label="Zoom out" disabled={scale <= minScale} onClick={() => changeZoom(-0.1)}>−</button>
          <button title="Reset zoom" onClick={() => setZoom(1)}>{scale < 0.01 ? "<1" : Math.round(scale * 100)}%</button>
          <button aria-label="Zoom in" disabled={scale >= MAX_SCALE} onClick={() => changeZoom(0.1)}>+</button>
          <button disabled={!avail} title="Fit graph to width" aria-description="Keeps titles readable. Use the minimap if the graph is wider." onClick={() => setZoom("fit")}>Fit</button>
        </div>
      </div>
      <div class={`mm-scroll d-${direction}`} ref={box} onScroll={({ currentTarget }) => {
        if (active && !paused.current && currentTarget.clientWidth) {
          viewport.current = { left: currentTarget.scrollLeft, top: currentTarget.scrollTop };
        }
      }}>
        <div class="mm-sizer" style={{ width: lay.width * scale, height: lay.height * scale }}>
          <div class="mm-canvas" style={{ width: lay.width, height: lay.height, transform: scale !== 1 ? `scale(${scale})` : undefined }}>
            <svg class="mm-edges" width={lay.width} height={lay.height} aria-hidden="true">
              <defs>{["normal", "hot"].map((tone) => (
                <marker key={tone} id={`mm-arrow-${tone}`} class={`mm-arrow-${tone}`} viewBox="0 0 8 8"
                  refX={8} refY={4} markerWidth={8} markerHeight={8} markerUnits="userSpaceOnUse" orient="auto">
                  <polygon points="0,0 8,4 0,8" />
                </marker>
              ))}</defs>
              {edges.map((e) => {
                const hot = path?.hot(e);
                return <path key={`${e.from}>${e.to}`} d={e.d} marker-end={`url(#mm-arrow-${hot ? "hot" : "normal"})`} class={hot ? "hot" : path ? "dim" : ""} />;
              })}
            </svg>
            {nodes.map((n) => {
              const b = lay.boxes.get(n.id);
              if (!b) return null;
              const tries = n.segments.filter((s) => s.kind === "run" || s.kind === "work").length;
              const by = handler(n);
              const p = phaseIn(n);
              const state = shortStatus(n);
              const quiet = compact && state === "done" && tries <= 1;
              const label = [kindLabel(n), by, n.title ?? n.id, state, tries > 1 && `${tries} tries`].filter(Boolean).join(" · ");
              return (
                <button
                  key={n.id}
                  data-node={n.id}
                  aria-label={label}
                  aria-pressed={selected === n.id}
                  class={`mm-node k-${n.kind} s-${n.status} p-${p}${n.origin > 0 ? " added" : ""}${selected === n.id ? " sel" : ""}${path && !path.visible.has(n.id) ? " dim" : ""}`}
                  style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: nodeWidth, height: NODE_H }}
                  onClick={() => onPick(n.id)}
                  title={`${label}${showTaskId(n) ? ` (${n.id})` : ""}\n${n.text}`}
                >
                  <span class="mm-node-meta">
                    <span class="mm-node-kind">{kindLabel(n)}</span>
                    {by && <span class="mm-by" title={by}>{compact ? by.replace(/ subagent$/, "") : by}</span>}
                    {quiet && <StatusIcon node={n} />}
                  </span>
                  <span class="mm-node-top">
                    <span class={`mm-node-title${n.title ? "" : " mm-mono"}`}>{n.title ?? n.id}</span>
                  </span>
                  {!quiet && <span class="mm-node-meta">
                    <StatusIcon node={n} />
                    <span class="mm-state">{state}{tries > 1 ? ` · ${tries} tries` : ""}</span>
                  </span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
