/**
 * 그래프가 바뀌는 순간을 눈으로 따라갈 수 있게 한다.
 * 화면은 늘 마지막 배치로 먼저 그려지고, 여기서는 옛 자리에서 그 자리까지 가는 모습만 덧입힌다.
 * 그래서 움직임을 끄거나 중간에 멈춰도 남는 것은 마지막 배치다.
 */
import type { Edge, Layout } from "./layout.js";

const MOVE_MS = 340;
const FLASH_MS = 1100;
/** 이보다 큰 그래프는 움직이지 않고 바로 바꾼다. */
const MAX_PARTS = 600;

const still = () => document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const edgeId = (e: Edge) => `${e.from}>${e.to}`;

/** 스크롤 칸 안에서 그래프가 놓인 곳과 배율. 배치 좌표를 화면 좌표로 옮길 때 쓴다. */
interface Frame { x: number; y: number; scale: number }
type Rect = { x: number; y: number; width: number; height: number };
interface Shown { frame: Frame; rects: Map<string, Rect>; paths: Map<string, string> }
/** 바뀌기 직전의 모습. leaving: 사라질 칸과 선의 복사본. */
export interface Before extends Shown { leaving: { el: Element; rect?: Rect }[] }

const NUMBER = /-?\d+(?:\.\d+)?(?:e-?\d+)?/g;
const shapeOf = (d: string) => d.replace(NUMBER, "");
/** 점으로 나눠 옮길 때 점 사이 거리(px). 넓으면 도는 곳이 각져 보인다. */
const POINT_GAP = 5;
const MAX_POINTS = 160;

/** 한 선의 모양에서 다른 모양으로. 명령이 같으면 숫자만 옮기고, 다르면 같은 수의 점으로 나눠 옮긴다. */
function between(path: SVGPathElement, from: string, to: string): (t: number) => string {
  const lengthOf = (d: string) => {
    path.setAttribute("d", d);
    return path.getTotalLength();
  };
  const points = (d: string, count: number) => {
    const length = lengthOf(d);
    return Array.from({ length: count + 1 }, (_, i) => path.getPointAtLength((length * i) / count)).flatMap((p) => [p.x, p.y]);
  };
  const same = shapeOf(from) === shapeOf(to);
  const count = same ? 0 : Math.min(MAX_POINTS, Math.max(1, Math.ceil(Math.max(lengthOf(from), lengthOf(to)) / POINT_GAP)));
  const [a, b] = same ? [from, to].map((d) => d.match(NUMBER)!.map(Number)) as [number[], number[]] : [points(from, count), points(to, count)];
  const mix = (t: number) => a.map((v, i) => v + (b[i]! - v) * t);
  if (!same) return (t) => mix(t).reduce((d, v, i) => d + (i === 0 ? "M" : i % 2 ? "," : " L") + v.toFixed(2), "");
  return (t) => {
    const values = mix(t);
    let i = 0;
    return to.replace(NUMBER, () => values[i++]!.toFixed(2));
  };
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** 그래프 한 장의 움직임. canvas는 배치 좌표를 쓰는 요소, box는 그것을 담은 스크롤 칸. */
export class GraphMotion {
  /** 움직이는 중이면 지금 보이는 자리. 다음 배치가 오면 여기서 이어 간다. */
  private now: Pick<Shown, "rects" | "paths"> | undefined;
  private timer = 0;

  private frame(box: HTMLElement, canvas: HTMLElement, scale: number): Frame {
    const [a, b] = [box.getBoundingClientRect(), canvas.getBoundingClientRect()];
    return { x: b.left - a.left, y: b.top - a.top, scale };
  }

  private parts(canvas: HTMLElement) {
    return {
      cells: new Map(Array.from(canvas.querySelectorAll<HTMLElement>("[data-cell]"), (el) => [el.dataset.cell!, el])),
      lines: new Map(Array.from(canvas.querySelectorAll<SVGPathElement>("path[data-edge]"), (el) => [el.dataset.edge!, el])),
    };
  }

  /** 새 배치를 그리기 직전에 부른다. DOM은 읽기만 한다. */
  before(box: HTMLElement, lay: Layout, next: Layout, scale: number): Before | undefined {
    const canvas = box.querySelector<HTMLElement>(".mm-canvas");
    if (!canvas || !box.clientWidth || still() || lay.boxes.size + lay.edges.length + next.edges.length > MAX_PARTS) return undefined;
    const { cells, lines } = this.parts(canvas);
    const rects = this.now?.rects ?? new Map<string, Rect>(lay.boxes);
    const paths = this.now?.paths ?? new Map(lay.edges.map((e) => [edgeId(e), e.d]));
    const kept = new Set(next.edges.map(edgeId));
    const leaving: Before["leaving"] = [];
    for (const [id, el] of cells) if (!next.boxes.has(id) && rects.has(id)) leaving.push({ el: el.cloneNode(true) as Element, rect: rects.get(id)! });
    for (const [id, el] of lines) if (!kept.has(id)) leaving.push({ el: el.cloneNode(true) as Element });
    return { frame: this.frame(box, canvas, scale), rects: new Map(rects), paths: new Map(paths), leaving };
  }

  /** 새 배치를 그리고 스크롤까지 맞춘 뒤에 부른다. */
  play(box: HTMLElement, lay: Layout, scale: number, was: Before) {
    this.stop(box, lay);
    const canvas = box.querySelector<HTMLElement>(".mm-canvas")!;
    const { cells, lines } = this.parts(canvas);
    const frame = this.frame(box, canvas, scale);
    // 옛 배치 좌표 → 화면에서 같은 자리인 새 배치 좌표. 스크롤이나 배율이 함께 바뀌어도 보이던 곳에서 출발한다.
    const ratio = was.frame.scale / scale;
    const dx = (was.frame.x - frame.x) / scale;
    const dy = (was.frame.y - frame.y) / scale;
    const rectAt = (r: Rect): Rect => ({ x: r.x * ratio + dx, y: r.y * ratio + dy, width: r.width * ratio, height: r.height * ratio });
    const pathAt = (d: string) => {
      let i = 0;
      return d.replace(NUMBER, (v) => String(Number(v) * ratio + (i++ % 2 ? dy : dx)));
    };

    this.leave(canvas, was.leaving, rectAt, `matrix(${ratio} 0 0 ${ratio} ${dx} ${dy})`);
    const moves: ((t: number) => void)[] = [];
    const now = { rects: new Map<string, Rect>(), paths: new Map<string, string>() };
    for (const [id, to] of lay.boxes) {
      const el = cells.get(id);
      const old = was.rects.get(id);
      if (!el) continue;
      if (!old) {
        el.animate([{ opacity: 0, scale: .94 }, {}], { duration: MOVE_MS, delay: MOVE_MS / 2, easing: "ease-out", fill: "backwards" });
        continue;
      }
      const from = rectAt(old);
      if ((["x", "y", "width", "height"] as const).every((k) => Math.abs(from[k] - to[k]) < 0.5)) continue;
      moves.push((t) => {
        const at = (k: keyof Rect) => from[k] + (to[k] - from[k]) * t;
        const r = { x: at("x"), y: at("y"), width: at("width"), height: at("height") };
        now.rects.set(id, r);
        put(el, r);
      });
    }
    for (const e of lay.edges) {
      const id = edgeId(e);
      const el = lines.get(id);
      const old = was.paths.get(id);
      if (!el) continue;
      if (old === undefined) {
        // 이어질 칸이 자리를 잡은 뒤에 나타난다.
        el.animate([{ opacity: 0 }, {}], { duration: MOVE_MS, delay: MOVE_MS, fill: "backwards" });
        continue;
      }
      const from = pathAt(old);
      if (from === e.d) continue;
      const draw = between(el, from, e.d);
      moves.push((t) => {
        const d = draw(t);
        now.paths.set(id, d);
        el.setAttribute("d", d);
      });
    }
    if (!moves.length) return;
    for (const [id, r] of lay.boxes) now.rects.set(id, r);
    for (const e of lay.edges) now.paths.set(edgeId(e), e.d);
    this.now = now;
    // 줄어든 그래프의 옛 자리가 새 크기 밖이어도 잘리지 않게 한다.
    canvas.parentElement!.style.overflow = "visible";
    const start = performance.now();
    const step = () => {
      const t = (performance.now() - start) / MOVE_MS;
      if (t >= 1) return this.stop(box, lay);
      moves.forEach((move) => move(easeOut(Math.max(0, t))));
      this.timer = requestAnimationFrame(step);
    };
    step();
  }

  /** 움직임을 끝내고 배치가 정한 자리에 둔다. */
  stop(box: HTMLElement, lay: Layout) {
    cancelAnimationFrame(this.timer);
    if (!this.now) return;
    this.now = undefined;
    box.querySelector<HTMLElement>(".mm-sizer")!.style.overflow = "";
    const { cells, lines } = this.parts(box);
    for (const [id, r] of lay.boxes) if (cells.has(id)) put(cells.get(id)!, r);
    for (const e of lay.edges) lines.get(edgeId(e))?.setAttribute("d", e.d);
  }

  private leave(canvas: HTMLElement, leaving: Before["leaving"], rectAt: (r: Rect) => Rect, matrix: string) {
    const layer = canvas.querySelector<HTMLElement>(".mm-leaving")!;
    for (const { el, rect } of leaving) {
      // 남은 모습일 뿐이라 누르거나 찾을 수 없어야 한다.
      for (const part of [el, ...Array.from(el.querySelectorAll("*"))]) for (const name of ["data-node", "data-cell", "data-edge", "aria-pressed"]) part.removeAttribute(name);
      if (rect) {
        const at = rectAt(rect);
        put(el as HTMLElement, at);
        layer.append(el);
      } else {
        el.setAttribute("transform", matrix);
        layer.querySelector("svg")!.append(el);
      }
      const fade = el.animate([{ opacity: .6 }, { opacity: 0 }], { duration: rect ? MOVE_MS * 1.4 : MOVE_MS / 2, fill: "forwards" });
      fade.onfinish = fade.oncancel = () => el.remove();
    }
  }
}

function put(el: HTMLElement, r: Rect) {
  el.style.transform = `translate(${r.x}px, ${r.y}px)`;
  el.style.width = `${r.width}px`;
  el.style.height = `${r.height}px`;
}

/** 상태가 바뀐 작업을 그 상태의 색으로 한 번 반짝인다. 보이는 것만 (숨긴 보기의 줄은 건너뛴다). */
export function flash(root: HTMLElement, ids: Set<string>) {
  if (!ids.size || still()) return;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-node], [data-task], [data-row]"))) {
    if (!ids.has((el.dataset.node ?? el.dataset.task ?? el.dataset.row)!) || !el.offsetParent) continue;
    const card = el.classList.contains("mm-node");
    const tint = { backgroundColor: "color-mix(in srgb, var(--mm-phase) 22%, var(--mm-panel))" };
    const ring = (size: number, strength: number) => card ? { boxShadow: `0 0 0 ${size}px color-mix(in srgb, var(--mm-phase) ${strength}%, transparent)` } : {};
    el.animate([{ ...ring(0, 70) }, { ...tint, ...ring(3, 70), offset: .3 }, { ...ring(9, 0) }], { duration: FLASH_MS, easing: "ease-out" });
  }
}
