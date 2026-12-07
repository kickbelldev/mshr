/**
 * 의존 그래프 배치. 층은 왼쪽 → 오른쪽(right) 또는 위 → 아래(down)로 쌓는다.
 * 계산은 방향과 상관없이 "깊이 축(층)"과 "옆 축(층 안 자리)"으로 하고, 마지막에 화면 좌표로 옮긴다.
 *
 * 1. 층: 뿌리에서의 가장 긴 경로.
 * 2. 여러 층을 건너뛰는 간선에는 빈 점(dummy)을 넣어 자리를 잡는다 (간선이 노드를 가로지르지 않게).
 * 3. 층 안 순서: 뿌리부터 깊이 우선으로 처음 순서를 잡고(같은 가지가 붙어 있게), 이웃 평균 위치로 몇 번 다듬는다.
 * 4. 세로 위치: 이웃 가운데로 끌어당기되 겹치지 않게. 그래서 갈라지는 가지가 부모를 중심으로 펼쳐진다.
 * 5. 간선: 층 사이에서 직각으로 꺾는다. 한 노드에서 나가는 간선이 세로줄을 같이 써서 나무처럼 갈라진다.
 *
 * 입력 순서가 같은 층 안 순서의 출발점이다: 시작 시각 순으로 주면 먼저 돈 노드가 위에 온다.
 */

export interface LayoutInput {
  id: string;
  needs: string[];
}

export interface Box {
  id: string;
  x: number;
  y: number;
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
  /** 층 사이 간격 (간선이 꺾이는 자리) */
  layerGap: number;
  /** 같은 층 안 노드 사이 간격 */
  siblingGap: number;
  pad: number;
  /** 층을 쌓는 방향. 기본 right */
  direction?: Direction;
  /** 간선 모서리 둥글기 */
  radius?: number;
}

type Item = { id: string; dummy: boolean; layer: number; h: number; up: string[]; down: string[] };

export function layout(nodes: LayoutInput[], o: LayoutOptions): Layout {
  const right = (o.direction ?? "right") === "right";
  // 깊이 축으로 노드가 차지하는 길이와, 옆 축으로 차지하는 길이
  const deep = right ? o.nodeWidth : o.nodeHeight;
  const side = right ? o.nodeHeight : o.nodeWidth;
  // (깊이, 옆) → 화면 좌표
  const at = (d: number, c: number) => (right ? `${d},${c}` : `${c},${d}`);
  const ids = new Set(nodes.map((n) => n.id));
  const needs = new Map(nodes.map((n) => [n.id, n.needs.filter((d) => ids.has(d) && d !== n.id)]));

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

  // 2. 항목과 빈 점
  const items = new Map<string, Item>();
  for (const n of nodes) items.set(n.id, { id: n.id, dummy: false, layer: layerOf.get(n.id)!, h: side, up: [], down: [] });
  const chains: { from: string; to: string; path: string[] }[] = [];
  for (const n of nodes) {
    for (const dep of needs.get(n.id) ?? []) {
      const a = items.get(dep)!;
      const b = items.get(n.id)!;
      const path = [dep];
      let prev = a;
      for (let l = a.layer + 1; l < b.layer; l++) {
        const d: Item = { id: `~${dep}>${n.id}@${l}`, dummy: true, layer: l, h: 2, up: [prev.id], down: [] };
        prev.down.push(d.id);
        items.set(d.id, d);
        path.push(d.id);
        prev = d;
      }
      prev.down.push(b.id);
      b.up.push(prev.id);
      path.push(b.id);
      chains.push({ from: dep, to: n.id, path });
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
  for (const n of nodes) if ((needs.get(n.id) ?? []).length === 0) visit(items.get(n.id)!);
  for (const it of items.values()) visit(it);
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];

  const index = new Map<string, number>();
  const reindex = () => layers.forEach((l) => l.forEach((it, i) => index.set(it.id, i)));
  reindex();
  const bary = (list: string[], fallback: number) =>
    list.length === 0 ? fallback : list.reduce((s, x) => s + index.get(x)!, 0) / list.length;
  for (let pass = 0; pass < 6; pass++) {
    const down = pass % 2 === 0;
    const order = down ? layers.map((_, i) => i).slice(1) : layers.map((_, i) => i).reverse().slice(1);
    for (const li of order) {
      const layer = layers[li]!;
      const keyed = layer.map((it, i) => ({ it, k: bary(down ? it.up : it.down, i), i }));
      keyed.sort((a, b) => a.k - b.k || a.i - b.i);
      layers[li] = keyed.map((x) => x.it);
      layers[li]!.forEach((it, i) => index.set(it.id, i));
    }
  }

  // 4. 옆 축 위치 (right면 세로, down이면 가로)
  const y = new Map<string, number>();
  const half = (it: Item) => it.h / 2;
  const gap = (a: Item, b: Item) => (a.dummy && b.dummy ? 8 : a.dummy || b.dummy ? o.siblingGap / 2 + 4 : o.siblingGap);
  for (const layer of layers) {
    let cur = 0;
    for (const it of layer) {
      y.set(it.id, cur + half(it));
      cur += it.h + o.siblingGap;
    }
  }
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
  const mean = (list: string[]) => (list.length ? list.reduce((s, x) => s + y.get(x)!, 0) / list.length : undefined);
  for (let pass = 0; pass < 8; pass++) {
    if (pass % 2 === 0) for (let li = 1; li < layers.length; li++) settle(layers[li]!, (it) => mean(it.up));
    else for (let li = layers.length - 2; li >= 0; li--) settle(layers[li]!, (it) => mean(it.down));
  }
  for (let li = 1; li < layers.length; li++) settle(layers[li]!, (it) => mean(it.up));

  const minY = Math.min(0, ...[...items.values()].map((it) => y.get(it.id)! - half(it)));
  const maxY = Math.max(side, ...[...items.values()].map((it) => y.get(it.id)! + half(it)));
  const colX = (layer: number) => o.pad + layer * (deep + o.layerGap);

  const boxes = new Map<string, Box>();
  for (const n of nodes) {
    const it = items.get(n.id)!;
    const d = colX(it.layer);
    const c = o.pad + y.get(n.id)! - minY - side / 2;
    boxes.set(n.id, { id: n.id, layer: it.layer, x: right ? d : c, y: right ? c : d });
  }

  // 간선: 출발 노드 끝(오른쪽·아래) → 빈 점들(그 층을 곧게 지난다) → 도착 노드 앞(왼쪽·위). 좌표는 (깊이, 옆)
  const edges: Edge[] = chains.map(({ from, to, path }) => {
    const pts: [number, number][] = [];
    const ends: [Item, Item][] = []; // 각 구간의 출발·도착 항목
    path.forEach((id, i) => {
      if (i > 0) ends.push([items.get(path[i - 1]!)!, items.get(id)!]);
      const it = items.get(id)!;
      const cy = o.pad + y.get(id)! - minY;
      const x0 = colX(it.layer);
      if (i === 0) pts.push([x0 + deep, cy]);
      else if (i === path.length - 1) pts.push([x0, cy]);
      else pts.push([x0, cy], [x0 + deep, cy]);
    });
    let d = `M${at(pts[0]![0], pts[0]![1])}`;
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i - 1]!;
      const [qx, qy] = pts[i]!;
      const [a, b] = ends[Math.floor((i - 1) / 2)]!;
      if (Math.abs(py - qy) < 0.5) d += ` L${at(qx, qy)}`;
      else {
        // 직각으로 꺾는다. 갈라지는 간선은 출발 쪽에, 모이는 간선은 도착 쪽에 세로줄을 둔다:
        // 같은 노드의 간선끼리 줄을 같이 써서 가지처럼 보이고, 갈라짐과 모임이 한 줄에 섞이지 않는다.
        const g = qx - px;
        const mx = a.down.length > 1 ? px + g * 0.35 : b.up.length > 1 ? qx - g * 0.35 : px + g / 2;
        const dir = qy > py ? 1 : -1;
        const r = Math.min(o.radius ?? 8, Math.abs(qy - py) / 2, (qx - px) / 2);
        d += ` L${at(mx - r, py)} Q${at(mx, py)} ${at(mx, py + dir * r)} L${at(mx, qy - dir * r)} Q${at(mx, qy)} ${at(mx + r, qy)} L${at(qx, qy)}`;
      }
    }
    return { from, to, d };
  });

  const length = o.pad * 2 + Math.max(1, layers.length) * (deep + o.layerGap) - o.layerGap;
  const breadth = o.pad * 2 + (maxY - minY);
  return { width: right ? length : breadth, height: right ? breadth : length, boxes, edges };
}
