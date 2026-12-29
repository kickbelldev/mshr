/**
 * 의존 그래프 배치. 층은 왼쪽 → 오른쪽(right) 또는 위 → 아래(down)로 쌓는다.
 * 계산은 방향과 상관없이 "깊이 축(층)"과 "옆 축(층 안 자리)"으로 하고, 마지막에 화면 좌표로 옮긴다.
 *
 * 1. 층: 뿌리에서의 가장 긴 경로에서 시작해, 선의 길이 합이 줄어드는 만큼 뒤로 옮긴다.
 * 2. 여러 층을 건너뛰는 간선에는 빈 점(dummy)을 넣어 자리를 잡는다 (간선이 노드를 가로지르지 않게).
 * 3. 층 안 순서: 깊이 우선으로 처음 순서를 잡고(같은 가지가 붙어 있게), 이웃 평균 위치와 자리바꿈으로 엇갈림을 줄인다.
 *    뿌리에서 시작한 것부터 네 가지 순서로 해 보고 가장 적게 엇갈린 것을 쓴다.
 * 4. 세로 위치: 이웃의 선이 닿는 자리로 끌어당기되 겹치지 않게. 그래서 갈라지는 가지가 부모를 중심으로 펼쳐진다.
 *    여러 층을 지나는 선은 자리가 있으면 한 줄로 편다.
 * 5. 간선: 하나마다 칸에서 나가고 들어가는 자리를 따로 두고 층 사이를 둥글게 돌아 잇는다. 선을 합치지 않아 끝까지 따라갈 수 있다.
 *
 * 입력 순서가 같은 층 안 순서의 출발점이다: 계획에 적힌 순서로 주면 나중에 추가한 노드가 뒤에 온다.
 * 칸마다 크기가 다를 수 있다. 같은 층의 칸은 층이 시작하는 쪽에 맞춘다.
 */

export interface LayoutInput {
  id: string;
  needs: string[];
  /** 이 칸의 크기. 없으면 LayoutOptions의 nodeWidth·nodeHeight. */
  width?: number;
  height?: number;
}

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface Edge {
  from: string;
  to: string;
  /** SVG path */
  d: string;
}

export interface Layout {
  width: number;
  height: number;
  boxes: Map<string, Box>;
  edges: Edge[];
}

export type Direction = "right" | "down";

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  /** 층 사이 최소 간격. 옆으로 멀리 가는 간선이 있으면 늘어난다. */
  layerGap: number;
  /** 같은 층 안 노드 사이 간격 */
  siblingGap: number;
  pad: number;
  /** 층을 쌓는 방향. 기본 right */
  direction?: Direction;
}

type Item = { id: string; dummy: boolean; layer: number; deep: number; h: number; up: string[]; down: string[] };

function dependencies(nodes: LayoutInput[]) {
  const ids = new Set(nodes.map((n) => n.id));
  const needs = new Map(nodes.map((n) => [n.id, [...new Set(n.needs)].filter((d) => ids.has(d) && d !== n.id)]));

  // 1. 층
  const layerOf = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // 사이클 방어 (그래프 검증이 막지만)
    visiting.add(id);
    const v = Math.max(-1, ...(needs.get(id) ?? []).map(depth)) + 1;
    visiting.delete(id);
    layerOf.set(id, v);
    return v;
  };
  nodes.forEach((n) => depth(n.id));
  shorten(layerOf, needs);
  return { layerOf, needs };
}

/**
 * 일찍 끝나도 결과는 한참 뒤에 쓰이는 작업을 쓰는 쪽 가까이로 내린다. 가장 긴 경로만 따르면 이런 작업이 위에 남아,
 * 긴 선이 사이의 층을 모두 지나간다. 한 작업과 그 바로 뒤에 붙은 작업들을 함께 한 층 내렸을 때
 * 짧아지는 선이 길어지는 선보다 많으면 내린다. 전체 층 수는 늘지 않고, 같으면 이른 자리에 둔다.
 */
function shorten(layerOf: Map<string, number>, needs: Map<string, string[]>): void {
  const users = new Map<string, string[]>([...needs.keys()].map((id) => [id, []]));
  for (const [id, deps] of needs) for (const dep of deps) users.get(dep)!.push(id);
  const last = Math.max(...layerOf.values());
  /** 함께 내려야 하는 작업들. 마지막 층에 걸리면 없다. */
  const pushed = (id: string): Set<string> | undefined => {
    const group = new Set([id]);
    for (const it of group) {
      const layer = layerOf.get(it)!;
      if (layer === last) return;
      for (const user of users.get(it)!) if (layerOf.get(user) === layer + 1) group.add(user);
    }
    return group;
  };
  // 뒤쪽부터 본다: 쓰는 쪽이 먼저 자리를 잡아야 앞 작업이 따라 내려간다. 옮길 때마다 선의 길이 합이 줄어 반드시 끝난다.
  const order = [...needs.keys()].sort((a, b) => layerOf.get(b)! - layerOf.get(a)!);
  for (let moved = true; moved;) {
    moved = false;
    for (const id of order) {
      for (let group = pushed(id); group; group = pushed(id)) {
        let gain = 0;
        for (const it of group) {
          for (const user of users.get(it)!) if (!group.has(user)) gain++;
          for (const dep of needs.get(it)!) if (!group.has(dep)) gain--;
        }
        if (gain <= 0) break;
        for (const it of group) layerOf.set(it, layerOf.get(it)! + 1);
        moved = true;
      }
    }
  }
}

/** 작업마다 놓이는 층. 의존은 언제나 앞쪽 층에 있다. */
export function layersOf(nodes: LayoutInput[]): Map<string, number> {
  return dependencies(nodes).layerOf;
}

const arrowLength = 8; // graph.tsx의 SVG 마커 길이
const portGap = 10; // 한 칸에 드나드는 간선 사이 거리. 간선이 많으면 칸 안에 들어가게 좁힌다.
const portMargin = 8; // 칸 모서리에서 떨어지는 거리
const minBend = 6; // 선이 도는 곳의 가장 작은 반지름. 이보다 작으면 꺾인 것처럼 보인다.

/**
 * 층 사이를 건너는 선: 둥글게 돌아 나가 비스듬히 곧게 가다가 둥글게 돌아 들어간다. 좌표는 (깊이, 옆).
 * 두 끝을 곡선 하나로 이으면 옆으로 멀리 갈수록 끝이 뾰족하게 꺾인다. leave, enter: 도는 반지름 (층 사이 거리에 대한 비율, 합이 1 이하).
 */
function crossing([px, py]: [number, number], [qx, qy]: [number, number], leave: number, enter: number, at: (d: number, c: number) => string): string {
  const deep = qx - px;
  const side = Math.sign(qy - py);
  const [r, s] = [leave * deep, enter * deep];
  // 두 원에 함께 닿는 직선이 깊이 축과 이루는 각
  const across = Math.abs(qy - py) - r - s;
  const turn = Math.atan2(across, deep) + Math.asin(Math.min(1, (r + s) / Math.hypot(deep, across)));
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  const k = (4 / 3) * Math.tan(turn / 4); // 원호를 3차 곡선으로 그릴 때 조절점까지의 거리 (반지름의 배수)
  const p = (d: number, c: number) => at(px + d, py + side * c);
  const q = (d: number, c: number) => at(qx - d, qy - side * c);
  return `C${p(r * k, 0)} ${p(r * (sin - k * cos), r * (1 - cos - k * sin))} ${p(r * sin, r * (1 - cos))}`
    + ` L${q(s * sin, s * (1 - cos))}`
    + ` C${q(s * (sin - k * cos), s * (1 - cos - k * sin))} ${q(s * k, 0)} ${at(qx, qy)}`;
}

/** 순서대로 놓인 수에서 앞이 뒤보다 큰 짝의 수 (병합 정렬) */
function inversions(list: number[]): number {
  if (list.length < 2) return 0;
  const cut = list.length >> 1;
  const [a, b] = [list.slice(0, cut), list.slice(cut)];
  let n = inversions(a) + inversions(b);
  for (let i = 0, j = 0, k = 0; k < list.length; k++) {
    if (j >= b.length || (i < a.length && a[i]! <= b[j]!)) list[k] = a[i++]!;
    else {
      n += a.length - i;
      list[k] = b[j++]!;
    }
  }
  return n;
}

export function layout(nodes: LayoutInput[], o: LayoutOptions): Layout {
  const right = (o.direction ?? "right") === "right";
  // (깊이, 옆) → 화면 좌표
  const at = (d: number, c: number) => (right ? `${d},${c}` : `${c},${d}`);
  const { layerOf, needs } = dependencies(nodes);

  // 2. 항목과 빈 점
  const items = new Map<string, Item>();
  // 깊이 축으로 층이 차지하는 길이: 그 층에서 가장 큰 칸
  const layerDeep: number[] = [];
  for (const n of nodes) {
    const width = n.width ?? o.nodeWidth;
    const height = n.height ?? o.nodeHeight;
    const layer = layerOf.get(n.id)!;
    const deep = right ? width : height;
    items.set(n.id, { id: n.id, dummy: false, layer, deep, h: right ? height : width, up: [], down: [] });
    layerDeep[layer] = Math.max(layerDeep[layer] ?? 0, deep);
  }
  const chains: Item[][] = [];
  for (const n of nodes) {
    for (const dep of needs.get(n.id)!) {
      const a = items.get(dep)!;
      const b = items.get(n.id)!;
      const path = [a];
      let prev = a;
      for (let l = a.layer + 1; l < b.layer; l++) {
        const d: Item = { id: `~${dep}>${n.id}@${l}`, dummy: true, layer: l, deep: layerDeep[l]!, h: 2, up: [prev.id], down: [] };
        prev.down.push(d.id);
        items.set(d.id, d);
        path.push(d);
        prev = d;
      }
      prev.down.push(b.id);
      b.up.push(prev.id);
      path.push(b);
      chains.push(path);
    }
  }

  // 3. 층 안 순서. 어디서 시작하느냐에 따라 엇갈림이 덜 풀린 채 멈추기도 하므로, 몇 가지 순서에서 시작해 가장 적게 엇갈린 것을 쓴다.
  const index = new Map<string, number>();
  const place = (layer: Item[]) => layer.forEach((it, i) => index.set(it.id, i));
  /** 깊이 우선으로 발견한 순서. back이면 끝에서부터 의존을 거슬러 올라간다. */
  const discovered = (back: boolean, flip: boolean): Item[][] => {
    const found = Array.from(layerDeep, (): Item[] => []);
    const seen = new Set<string>();
    const visit = (it: Item) => {
      if (seen.has(it.id)) return;
      seen.add(it.id);
      found[it.layer]!.push(it);
      const next = back ? it.up : it.down;
      for (const id of flip ? [...next].reverse() : next) visit(items.get(id)!);
    };
    for (const n of nodes) {
      const it = items.get(n.id)!;
      if ((back ? it.down : it.up).length === 0) visit(it);
    }
    for (const it of items.values()) visit(it);
    return found;
  };
  /** 두 칸이 이 순서로 놓일 때 한쪽 이웃으로 가는 선이 서로 엇갈리는 수 */
  const crossed = (a: string[], b: string[]) => {
    let n = 0;
    for (const p of a) for (const q of b) if (index.get(p)! > index.get(q)!) n++;
    return n;
  };
  const bary = (list: string[], fallback: number) =>
    list.length === 0 ? fallback : list.reduce((s, x) => s + index.get(x)!, 0) / list.length;
  const total = (layers: Item[][]) => layers.reduce((sum, layer) => sum + inversions(
    layer.flatMap((it) => it.down.map((id) => index.get(id)!).sort((a, b) => a - b))), 0);
  // 평균 위치로만 정하면 엇갈림이 도로 늘기도 한다. 이웃한 둘을 바꿔 줄여 보고, 가장 적게 엇갈린 순서를 쓴다 (같으면 먼저 나온 것).
  const untangle = (layers: Item[][]) => {
    layers.forEach(place);
    let best = { crossings: total(layers), layers: layers.map((l) => [...l]) };
    for (let pass = 0; pass < 8 && best.crossings > 0; pass++) {
      const down = pass % 2 === 0;
      const order = down ? layers.map((_, i) => i).slice(1) : layers.map((_, i) => i).reverse().slice(1);
      for (const li of order) {
        const keyed = layers[li]!.map((it, i) => ({ it, k: bary(down ? it.up : it.down, i), i }));
        keyed.sort((a, b) => a.k - b.k || a.i - b.i);
        layers[li] = keyed.map((x) => x.it);
        place(layers[li]!);
      }
      for (let round = 0, moved = true; moved && round < 8; round++) {
        moved = false;
        for (const layer of layers) {
          for (let i = 1; i < layer.length; i++) {
            const [a, b] = [layer[i - 1]!, layer[i]!];
            if (crossed(a.up, b.up) + crossed(a.down, b.down) <= crossed(b.up, a.up) + crossed(b.down, a.down)) continue;
            [layer[i - 1], layer[i]] = [b, a];
            index.set(b.id, i - 1);
            index.set(a.id, i);
            moved = true;
          }
        }
      }
      const crossings = total(layers);
      if (crossings < best.crossings) best = { crossings, layers: layers.map((l) => [...l]) };
    }
    return best;
  };
  let best = untangle(discovered(false, false));
  for (const [back, flip] of [[true, false], [false, true], [true, true]] as const) {
    if (best.crossings === 0) break;
    const other = untangle(discovered(back, flip));
    if (other.crossings < best.crossings) best = other;
  }
  // 이어진 것이 없는 칸은 어디 있어도 엇갈리지 않는다. 가지 사이에 끼지 않게 계획에 적힌 순서로 층의 끝에 모은다.
  const alone = (it: Item) => it.up.length + it.down.length === 0;
  const loose = [...items.values()].filter(alone);
  const layers = best.layers.map((layer, i) => [...layer.filter((it) => !alone(it)), ...loose.filter((it) => it.layer === i)]);
  layers.forEach(place);

  // 간선이 드나드는 자리 (칸 가운데에서 떨어진 거리): 맞은편 칸이 놓인 순서대로 늘어놓아, 같은 칸의 간선끼리는 꼬이지 않는다.
  const ports = (it: Item, links: string[]) => {
    const step = Math.min(portGap, (it.h - 2 * portMargin) / (links.length - 1));
    const sorted = [...links].sort((a, b) => index.get(a)! - index.get(b)!);
    return new Map(sorted.map((id, i) => [id, links.length > 1 ? (i - (links.length - 1) / 2) * step : 0]));
  };
  const exits = new Map([...items.values()].map((it) => [it.id, ports(it, it.down)]));
  const entries = new Map([...items.values()].map((it) => [it.id, ports(it, it.up)]));
  const exitAt = (a: Item, b: Item) => y.get(a.id)! + exits.get(a.id)!.get(b.id)!;
  const entryAt = (a: Item, b: Item) => y.get(b.id)! + entries.get(b.id)!.get(a.id)!;

  // 4. 옆 축 위치 (right면 세로, down이면 가로)
  const y = new Map<string, number>();
  const half = (it: Item) => it.h / 2;
  const gap = (a: Item, b: Item) => (a.dummy && b.dummy ? 8 : a.dummy || b.dummy ? o.siblingGap / 2 + 4 : o.siblingGap);
  const settle = (layer: Item[], want: (it: Item) => number | undefined) => {
    // 원하는 자리에 가장 가깝게, 순서와 간격은 지키며 (간격을 뺀 좌표에서 단조 회귀: pool adjacent violators).
    if (layer.length === 0) return;
    const off: number[] = [0];
    for (let i = 1; i < layer.length; i++) off.push(off[i - 1]! + half(layer[i - 1]!) + gap(layer[i - 1]!, layer[i]!) + half(layer[i]!));
    const t = layer.map((it, i) => (want(it) ?? y.get(it.id)!) - off[i]!);
    const blocks: { sum: number; n: number }[] = [];
    for (const v of t) {
      blocks.push({ sum: v, n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2]!.sum / blocks[blocks.length - 2]!.n > blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.n) {
        const last = blocks.pop()!;
        blocks[blocks.length - 1]!.sum += last.sum;
        blocks[blocks.length - 1]!.n += last.n;
      }
    }
    let i = 0;
    for (const blk of blocks) for (let k = 0; k < blk.n; k++, i++) y.set(layer[i]!.id, blk.sum / blk.n + off[i]!);
  };
  // 이웃의 가운데가 아니라 선이 닿는 자리에 맞춘다: 곧게 갈 수 있는 선이 몇 px 차이로 꺾이지 않게.
  const mean = (list: string[], spot: (id: string) => number) => (list.length ? list.reduce((s, id) => s + spot(id), 0) / list.length : undefined);
  const fromUp = (it: Item) => mean(it.up, (id) => y.get(id)! + exits.get(id)!.get(it.id)! - entries.get(it.id)!.get(id)!);
  const fromDown = (it: Item) => mean(it.down, (id) => y.get(id)! + entries.get(id)!.get(it.id)! - exits.get(it.id)!.get(id)!);
  for (const layer of layers) {
    let cur = 0;
    for (const it of layer) {
      y.set(it.id, cur + half(it));
      cur += it.h + o.siblingGap;
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    if (pass % 2 === 0) for (let li = 1; li < layers.length; li++) settle(layers[li]!, fromUp);
    else for (let li = layers.length - 2; li >= 0; li--) settle(layers[li]!, fromDown);
  }
  for (let li = 1; li < layers.length; li++) settle(layers[li]!, fromUp);

  // 여러 층을 지나는 선은 위아래 칸 사이에 자리가 있는 만큼 한 줄로 편다. 나가는 자리, 들어가는 자리에 맞출 수 있으면 맞춘다.
  for (const path of chains) {
    if (path.length < 3) continue;
    let [low, high] = [-Infinity, Infinity];
    for (const it of path.slice(1, -1)) {
      const layer = layers[it.layer]!;
      const i = index.get(it.id)!;
      const [before, after] = [layer[i - 1], layer[i + 1]];
      if (before) low = Math.max(low, y.get(before.id)! + half(before) + gap(before, it) + half(it));
      if (after) high = Math.min(high, y.get(after.id)! - half(after) - gap(it, after) - half(it));
    }
    if (low > high) continue;
    const [a, b] = [path[0]!, path.at(-1)!];
    const leave = exitAt(a, path[1]!);
    const enter = entryAt(path.at(-2)!, b);
    const within = (v: number) => Math.min(high, Math.max(low, v));
    // 조금 모자라는 것은 5에서 드나드는 자리를 옮겨 메운다.
    const near = (v: number) => Math.abs(within(v) - v) <= portGap / 2;
    const line = within(!near(leave) && near(enter) ? enter : leave);
    for (const it of path.slice(1, -1)) y.set(it.id, line);
  }

  // 5. 몇 px 차이로 꺾이는 선은 드나드는 자리를 옮겨 곧게 편다 (같은 칸의 다른 선과 붙지 않는 만큼만).
  const nudge = (it: Item, side: Map<string, number>, link: string, by: number) => {
    const to = side.get(link)! + by;
    if (it.dummy || Math.abs(to) > half(it) - portMargin) return false;
    for (const [id, at] of side) {
      if (id !== link && (Math.abs(at - to) < portGap * 0.7 || Math.sign(at - to) !== Math.sign(at - side.get(link)!))) return false;
    }
    side.set(link, to);
    return true;
  };
  // 하나만 옮길 자리가 없으면 그쪽 선을 모두 같은 만큼 옮긴다. 이미 곧은 선이 있으면 그대로 둔다.
  const shift = (it: Item, side: Map<string, number>, by: number, straight: (link: string) => boolean) => {
    if (it.dummy || [...side].some(([id, at]) => Math.abs(at + by) > half(it) - portMargin || straight(id))) return false;
    for (const [id, at] of side) side.set(id, at + by);
    return true;
  };
  for (const a of items.values()) {
    for (const id of a.down) {
      const b = items.get(id)!;
      const by = entryAt(a, b) - exitAt(a, b);
      if (Math.abs(by) < 0.01 || Math.abs(by) > portGap * 1.5) continue;
      const [out, into] = [exits.get(a.id)!, entries.get(b.id)!];
      const level = (p: Item, q: Item) => Math.abs(entryAt(p, q) - exitAt(p, q)) < 0.01;
      if (Math.abs(by) <= portGap * 0.8 && (nudge(a, out, b.id, by) || nudge(b, into, a.id, -by))) continue;
      if (!shift(b, into, -by, (link) => level(items.get(link)!, b))) shift(a, out, by, (link) => level(a, items.get(link)!));
    }
  }

  const minY = Math.min(0, ...[...items.values()].map((it) => y.get(it.id)! - half(it)));
  const maxY = Math.max(0, ...[...items.values()].map((it) => y.get(it.id)! + half(it)));
  const layerStart = [o.pad];
  layers.slice(0, -1).forEach((layer, i) => {
    // 멀리 가는 곡선이 가파르게 서면 옆 선과 붙어 보이므로 간격을 넓힌다.
    const reach = Math.max(0, ...layer.flatMap((a) => a.down.map((id) => Math.abs(entryAt(a, items.get(id)!) - exitAt(a, items.get(id)!)))));
    const gap = Math.min(o.layerGap * 1.25, Math.max(o.layerGap, reach / 4));
    layerStart.push(layerStart[i]! + layerDeep[i]! + gap);
  });

  const boxes = new Map<string, Box>();
  for (const n of nodes) {
    const it = items.get(n.id)!;
    const d = layerStart[it.layer]!;
    const c = o.pad + y.get(n.id)! - minY - half(it);
    boxes.set(n.id, {
      id: n.id, layer: it.layer, x: right ? d : c, y: right ? c : d,
      width: right ? it.deep : it.h, height: right ? it.h : it.deep,
    });
  }

  // 같은 칸에서 같은 쪽으로 도는 선들은 도는 반지름을 달리해 겹치지 않게 한다: 가는 쪽으로 앞선 자리의 선이 층 사이의 앞쪽을 지난다.
  const turns = (it: Item, side: Map<string, number>, leaving: boolean) => {
    const away = (id: string) => {
      const [a, b] = leaving ? [it, items.get(id)!] : [items.get(id)!, it];
      return Math.sign(entryAt(a, b) - exitAt(a, b));
    };
    const least = minBend / (o.layerGap - arrowLength);
    const size = new Map<string, number>();
    for (const way of [-1, 1]) {
      const ids = [...side.keys()].filter((id) => away(id) === way).sort((a, b) => way * (side.get(b)! - side.get(a)!));
      if (ids.length > 1) ids.forEach((id, i) => size.set(id, least + (0.5 - least) * (leaving ? i : ids.length - 1 - i) / (ids.length - 1)));
    }
    return size;
  };
  const leaves = new Map([...items.values()].map((it) => [it.id, turns(it, exits.get(it.id)!, true)]));
  const enters = new Map([...items.values()].map((it) => [it.id, turns(it, entries.get(it.id)!, false)]));

  // 간선: 출발 노드 끝(오른쪽·아래) → 빈 점들(그 층을 곧게 지난다) → 도착 노드 앞(왼쪽·위). 좌표는 (깊이, 옆)
  const edges: Edge[] = chains.map((path) => {
    let d = "";
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const py = o.pad - minY + exitAt(a, b);
      const qy = o.pad - minY + entryAt(a, b);
      const px = layerStart[a.layer]! + layerDeep[a.layer]!;
      const qx = layerStart[b.layer]!;
      if (i === 1) d = `M${at(layerStart[a.layer]! + a.deep, py)}`;
      // 낮은 칸에서 나온 선과 빈 점을 지나는 선은 층이 끝나는 곳까지 곧게 간다.
      d += ` L${at(px, py)}`;
      // 곧은 선도 같은 명령으로 적는다: 배치가 바뀔 때 숫자만 옮겨 매끄럽게 움직인다 (motion.ts).
      const end = b.dummy ? qx : qx - arrowLength; // 화살표는 직선에 둔다
      // 혼자 도는 쪽은 맞은편에 맞춘다: 나란히 가는 선들이 끝까지 떨어져 있게 층과 거의 나란히 지난다.
      const [leave, enter] = [leaves.get(a.id)!.get(b.id), enters.get(b.id)!.get(a.id)];
      d += ` ${crossing([px, py], [end, qy], leave ?? 0.9 - (enter ?? 0.45), enter ?? 0.9 - (leave ?? 0.45), at)}`;
      d += ` L${at(qx, qy)}`;
    }
    return { from: path[0]!.id, to: path.at(-1)!.id, d };
  });

  const length = layerStart.at(-1)! + (layerDeep.at(-1) ?? 0) + o.pad;
  const breadth = o.pad * 2 + (maxY - minY);
  return { width: right ? length : breadth, height: right ? breadth : length, boxes, edges };
}
