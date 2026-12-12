import type { MapNode } from "@mshr/core";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { handler, phaseIn, useWidth, type Reveal } from "./format.js";
import { layout, type Direction, type Layout } from "./layout.js";
import { PHASE_SHORT } from "./phase.js";

/** 노드 카드 폭: 위에서 아래로 쌓을 때는 한 층이 가로로 늘어서므로 좁게. */
const NODE_W: Record<Direction, number> = { right: 164, down: 140 };
const NODE_H = 52;
/** 층 사이 간격: 옆으로 쌓을 때는 간선이 꺾일 자리가 더 필요하다. */
const LAYER_GAP: Record<Direction, number> = { right: 40, down: 28 };
/** 맞춤 보기에서 이보다 작게는 줄이지 않는다 (글자가 안 읽힌다): 그때는 가로로 넘긴다. */
const MIN_SCALE = 0.6;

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

export function Graph({ nodes, selected, reveal, onPick }: { nodes: MapNode[]; selected: string | null; reveal: Reveal | null; onPick: (id: string) => void }) {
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
