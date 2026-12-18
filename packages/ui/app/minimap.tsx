import type { RefObject } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import type { Layout } from "./layout.js";

interface MinimapProps {
  scroll: RefObject<HTMLDivElement>;
  layout: Layout;
  scale: number;
  active: boolean;
  selected: string | null;
  nodeWidth: number;
  nodeHeight: number;
}

const arrows = new Map<string, [number, number]>([
  ["ArrowLeft", [-1, 0]], ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]], ["ArrowDown", [0, 1]],
]);

export function Minimap({ scroll, layout, scale, active, selected, nodeWidth, nodeHeight }: MinimapProps) {
  const [viewport, setViewport] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !active) return;
    const measure = () => {
      const { clientWidth, clientHeight, scrollWidth, scrollHeight, scrollLeft, scrollTop } = el;
      if (!clientWidth || !clientHeight) return;
      setViewport(scrollWidth <= clientWidth && scrollHeight <= clientHeight ? null :
        new DOMRect(scrollLeft / scale, scrollTop / scale,
          Math.min(layout.width, clientWidth / scale), Math.min(layout.height, clientHeight / scale)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [scroll, layout, scale, active]);

  if (!viewport) return null;
  return (
    <button class="mm-minimap" aria-label="Graph minimap"
      title="Click to center, use arrow keys to pan, or press Enter to return to the selection or center."
      onClick={(event) => {
        const el = scroll.current;
        if (!el) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const node = selected && layout.boxes.get(selected);
        const x = event.detail ? (event.clientX - rect.left) / rect.width * layout.width
          : node ? node.x + nodeWidth / 2 : layout.width / 2;
        const y = event.detail ? (event.clientY - rect.top) / rect.height * layout.height
          : node ? node.y + nodeHeight / 2 : layout.height / 2;
        el.scrollTo(x * scale - el.clientWidth / 2, y * scale - el.clientHeight / 2);
      }}
      onKeyDown={(event) => {
        const el = scroll.current;
        const move = arrows.get(event.key);
        if (!el || !move) return;
        event.preventDefault();
        el.scrollBy(el.clientWidth * move[0] / 2, el.clientHeight * move[1] / 2);
      }}>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="none" aria-hidden="true">
        {layout.edges.map((edge) => <path key={edge.from + ">" + edge.to} d={edge.d} />)}
        {Array.from(layout.boxes.values(), (b) =>
          <rect key={b.id} x={b.x} y={b.y} width={nodeWidth} height={nodeHeight} rx={10} class={selected === b.id ? "sel" : ""} />)}
        <rect class="mm-minimap-viewport" x={viewport.x} y={viewport.y} width={viewport.width} height={viewport.height} />
      </svg>
    </button>
  );
}
