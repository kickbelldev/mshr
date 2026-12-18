import type { MapNode } from "@mshr/core";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { handler, kindLabel, phaseIn, shortStatus, useWidth, type Paths, type Reveal } from "./format.js";
import { layout, type Direction, type Layout } from "./layout.js";
import { StatusIcon } from "./icons.js";

const NODE_W = 176;
const NODE_H = 88;
const LAYER_GAP: Record<Direction, number> = { right: 32, down: 28 };
const MAX_SCALE = 1.6;

const layoutFor = (nodes: MapNode[], direction: Direction) => {
  // 같은 층 안에서는 먼저 시작한 노드가 앞에 오게, 시작 시각 순으로 넘긴다.
  const t = (n: MapNode) => n.segments[0]?.start ?? Infinity;
  const ordered = nodes.map((n, i) => ({ n, i })).sort((a, b) => t(a.n) - t(b.n) || a.i - b.i);
  return layout(
    ordered.map(({ n }) => ({ id: n.id, needs: n.needs })),
    { nodeWidth: NODE_W, nodeHeight: NODE_H, layerGap: LAYER_GAP[direction], siblingGap: 12, pad: 12, direction },
  );
};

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

export function Graph({ nodes, selected, reveal, onPick, fullWidth, paths, zoom, setZoom }: GraphProps) {
  // 모양(노드와 의존)이 같으면 배치를 다시 계산하지 않는다: 상태만 바뀌는 새로 고침에 노드가 움직이지 않게.
  const shape = nodes.map((n) => `${n.id}<${n.needs.join(",")}`).join("|");
  const lays = useMemo(() => ({ right: layoutFor(nodes, "right"), down: layoutFor(nodes, "down") }), [shape]);
  // 상세 패널이 열려도 그래프 방향은 본문 전체 폭으로 고른다.
  const [box, avail, settled] = useWidth<HTMLDivElement>();
  const direction = pickDirection(fullWidth, lays.right, lays.down);
  const lay = lays[direction];
  const settledDirection = useRef(direction);
  const turned = settledDirection.current !== direction;
  const scale = zoom === "fit" ? Math.min(1, (avail || lay.width) / lay.width) : zoom;
  const minScale = Math.min(0.4, (avail || lay.width) / lay.width);
  const changeZoom = (delta: number) => setZoom(Math.min(MAX_SCALE, Math.max(minScale, Math.round((scale + delta) * 100) / 100)));
  // 실패 선택 시 영향받는 작업, 차단 선택 시 그 원인까지의 경로만 강조한다.
  const chain = useMemo(() => {
    const ids = new Set<string>();
    if (!selected) return ids;
    for (const [id, roots] of paths) if (roots.has(selected)) ids.add(id);
    if (paths.has(selected)) {
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const queue = [selected];
      while (queue.length) {
        const id = queue.pop()!;
        if (ids.has(id)) continue;
        ids.add(id);
        for (const dep of byId.get(id)?.needs ?? []) {
          if (paths.has(dep) || paths.get(selected)?.has(dep)) queue.push(dep);
        }
      }
    }
    return ids;
  }, [selected, nodes, paths]);
  const near = useMemo(() => {
    if (!selected) return null;
    const s = new Set([selected]);
    for (const n of nodes) {
      if (n.id === selected) n.needs.forEach((d) => s.add(d));
      if (n.needs.includes(selected) || chain.has(n.id)) s.add(n.id);
    }
    return s;
  }, [selected, nodes, chain]);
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
    } else if (turned || selected) {
      target = box.current?.querySelector<HTMLElement>("[data-node]:focus-visible, [data-node].sel");
    }
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [reveal, avail, direction, scale, selected]);

  const agents = nodes.filter((n) => n.kind === "agent").length;
  return (
    <>
      <div class="mm-toolbar">
        <span>Task {nodes.length - agents} · Agent {agents}</span>
        <FindNode nodes={nodes} selected={selected} onFind={(id) => {
          if (id !== selected) onPick(id);
          else box.current?.querySelector<HTMLElement>(".mm-node.sel")?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }} />
        <div class="mm-zoom" role="group" aria-label="Graph zoom">
          <button aria-label="Zoom out" disabled={scale <= minScale} onClick={() => changeZoom(-0.1)}>−</button>
          <button title="Reset zoom" onClick={() => setZoom(1)}>{scale < 0.01 ? "<1" : Math.round(scale * 100)}%</button>
          <button aria-label="Zoom in" disabled={scale >= MAX_SCALE} onClick={() => changeZoom(0.1)}>+</button>
          <button disabled={!avail} title="Fit graph to width" onClick={() => setZoom("fit")}>Fit</button>
        </div>
      </div>
      <div class={`mm-scroll d-${direction}`} ref={box}>
        <div class="mm-sizer" style={{ width: lay.width * scale, height: lay.height * scale }}>
          <div class={`mm-canvas${turned ? " turned" : ""}`} style={{ width: lay.width, height: lay.height, transform: scale !== 1 ? `scale(${scale})` : undefined }}>
            <svg class="mm-edges" width={lay.width} height={lay.height} aria-hidden="true">
              {lay.edges.map((e) => {
                const hot = selected !== null && (e.from === selected || e.to === selected || (chain.has(e.from) && chain.has(e.to)));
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
                  aria-pressed={selected === n.id}
                  class={`mm-node k-${n.kind} s-${n.status} p-${p}${n.origin > 0 ? " added" : ""}${selected === n.id ? " sel" : ""}${near && !near.has(n.id) ? " dim" : ""}`}
                  style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: NODE_W, height: NODE_H }}
                  onClick={() => onPick(n.id)}
                  title={n.title ? `${n.title} (${n.id})\n${n.text}` : n.text}
                >
                  <span class="mm-node-meta">
                    <span class="mm-node-kind">{kindLabel(n)}</span>
                    {by && <span class="mm-by" title={by}>{by}</span>}
                  </span>
                  <span class="mm-node-top">
                    <StatusIcon node={n} />
                    <span class={`mm-node-title${n.title ? "" : " mm-mono"}`}>{n.title ?? n.id}</span>
                  </span>
                  <span class="mm-node-meta">
                    <span class="mm-state">{shortStatus(n)}{tries > 1 ? ` · ${tries} tries` : ""}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
