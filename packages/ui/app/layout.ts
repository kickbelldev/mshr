/**
 * 의존 그래프 배치. 층은 왼쪽 → 오른쪽(right) 또는 위 → 아래(down)로 쌓는다.
 * 계산은 방향과 상관없이 "깊이 축(층)"과 "옆 축(층 안 자리)"으로 하고, 마지막에 화면 좌표로 옮긴다.
 *
 * 1. 층: 뿌리에서의 가장 긴 경로.
 * 2. 여러 층을 건너뛰는 간선에는 빈 점(dummy)을 넣어 자리를 잡는다 (간선이 노드를 가로지르지 않게).
 * 3. 층 안 순서: 뿌리부터 깊이 우선으로 처음 순서를 잡고(같은 가지가 붙어 있게), 이웃 평균 위치와 자리바꿈으로 엇갈림을 줄인다.
 * 4. 세로 위치: 이웃의 선이 닿는 자리로 끌어당기되 겹치지 않게. 그래서 갈라지는 가지가 부모를 중심으로 펼쳐진다.
 *    여러 층을 지나는 선은 자리가 있으면 한 줄로 편다.
 * 5. 간선: 하나마다 칸에서 나가고 들어가는 자리를 따로 두고 층 사이를 곡선으로 잇는다. 선을 합치지 않아 끝까지 따라갈 수 있다.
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
  return { layerOf, needs };
}

/** 뿌리에서의 최장 경로로 층을 정한다. */
export function layersOf(nodes: LayoutInput[]): Map<string, number> {
  return dependencies(nodes).layerOf;
}

const arrowLength = 8; // graph.tsx의 SVG 마커 길이
const portGap = 10; // 한 칸에 드나드는 간선 사이 거리. 간선이 많으면 칸 안에 들어가게 좁힌다.
const portMargin = 8; // 칸 모서리에서 떨어지는 거리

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

  // 3. 층 안 순서: 깊이 우선 발견 순서
  const layers: Item[][] = [];
  const seen = new Set<string>();
  const visit = (it: Item) => {
    if (seen.has(it.id)) return;
    seen.add(it.id);
    (layers[it.layer] ??= []).push(it);
    for (const c of it.down) visit(items.get(c)!);
  };
  for (const n of nodes) if (items.get(n.id)!.up.length === 0) visit(items.get(n.id)!);
  for (const it of items.values()) visit(it);
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];

  const index = new Map<string, number>();
  const place = (layer: Item[]) => layer.forEach((it, i) => index.set(it.id, i));
  layers.forEach(place);
  /** 두 칸이 이 순서로 놓일 때 한쪽 이웃으로 가는 선이 서로 엇갈리는 수 */
  const crossed = (a: string[], b: string[]) => {
    let n = 0;
    for (const p of a) for (const q of b) if (index.get(p)! > index.get(q)!) n++;
    return n;
  };
  const bary = (list: string[], fallback: number) =>
    list.length === 0 ? fallback : list.reduce((s, x) => s + index.get(x)!, 0) / list.length;
  const total = () => layers.reduce((sum, layer) => sum + inversions(
    layer.flatMap((it) => it.down.map((id) => index.get(id)!).sort((a, b) => a - b))), 0);
  // 평균 위치로만 정하면 엇갈림이 도로 늘기도 한다. 이웃한 둘을 바꿔 줄여 보고, 가장 적게 엇갈린 순서를 쓴다 (같으면 먼저 나온 것).
  let best = { crossings: total(), layers: layers.map((l) => [...l]) };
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
    const crossings = total();
    if (crossings < best.crossings) best = { crossings, layers: layers.map((l) => [...l]) };
  }
  best.layers.forEach((layer, i) => place((layers[i] = layer)));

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
  for (const a of items.values()) {
    for (const id of a.down) {
      const b = items.get(id)!;
      const by = entryAt(a, b) - exitAt(a, b);
      if (Math.abs(by) < 0.01 || Math.abs(by) > portGap * 0.8) continue;
      if (!nudge(a, exits.get(a.id)!, b.id, by)) nudge(b, entries.get(b.id)!, a.id, -by);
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
      if (Math.abs(qy - py) >= 0.5) {
        const end = b.dummy ? qx : qx - arrowLength; // 화살표는 직선에 둔다
        const mid = (px + end) / 2;
        d += ` C${at(mid, py)} ${at(mid, qy)} ${at(end, qy)}`;
      }
      d += ` L${at(qx, qy)}`;
    }
    return { from: path[0]!.id, to: path.at(-1)!.id, d };
  });

  const length = layerStart.at(-1)! + (layerDeep.at(-1) ?? 0) + o.pad;
  const breadth = o.pad * 2 + (maxY - minY);
  return { width: right ? length : breadth, height: right ? breadth : length, boxes, edges };
}
