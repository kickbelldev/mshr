import { describe, expect, it } from "vitest";

import { keptLayout, layout, type LayoutInput, type LayoutOptions } from "./layout.js";

const opts: LayoutOptions = { nodeWidth: 100, nodeHeight: 40, layerGap: 30, siblingGap: 10, pad: 5 };
const fan = [
  { id: "a", needs: [] },
  { id: "b", needs: ["a"] },
  { id: "c", needs: ["a"] },
  { id: "d", needs: ["b", "c"] },
];

describe("graph layout", () => {
  it("stacks layers left to right by default", () => {
    const l = layout(fan, opts);
    expect(l.boxes.get("a")!.x).toBe(5);
    expect(l.boxes.get("b")!.x).toBe(l.boxes.get("c")!.x);
    expect(l.boxes.get("d")!.x).toBe(5 + 2 * 130);
    expect(l.width).toBe(5 * 2 + 3 * 100 + 2 * 30);
    expect(l.boxes.get("b")!.y).not.toBe(l.boxes.get("c")!.y);
  });

  it("stacks layers top to bottom when asked, as the same layout turned", () => {
    const right = layout(fan, opts);
    const down = layout(fan, { ...opts, direction: "down" });
    expect(down.boxes.get("a")!.y).toBe(5);
    expect(down.boxes.get("d")!.y).toBe(5 + 2 * (40 + 30));
    expect(down.boxes.get("b")!.y).toBe(down.boxes.get("c")!.y);
    // 같은 층의 형제는 옆으로 늘어서고, 옆 축 길이는 노드 폭으로 잰다
    expect(Math.abs(down.boxes.get("b")!.x - down.boxes.get("c")!.x)).toBeGreaterThanOrEqual(100 + 10);
    expect(down.height).toBe(5 * 2 + 3 * 40 + 2 * 30);
    expect(down.width).toBeLessThan(right.width);
    // 간선은 출발 노드 아래에서 나와 도착 노드 위로 들어간다
    const ab = down.edges.find((e) => e.from === "a" && e.to === "b")!;
    const a = down.boxes.get("a")!;
    // b와 c로 나가는 두 선이 아래쪽 가운데를 중심으로 10px 떨어져 나간다
    expect(ab.d.startsWith(`M${a.x + 45},${a.y + 40}`)).toBe(true);
  });
});

const branches = [
  { id: "audit", needs: [] }, { id: "cards", needs: [] }, { id: "tests", needs: [] },
  { id: "deps", needs: [] }, { id: "verify", needs: ["deps", "tests", "views", "links", "find", "projects"] },
  { id: "probe", needs: [] }, { id: "screen", needs: ["ui"] }, { id: "review", needs: ["ui", "audit", "probe"] },
  { id: "views", needs: ["cards"] }, { id: "links", needs: ["cards"] },
  { id: "find", needs: ["cards"] }, { id: "projects", needs: [] }, { id: "large", needs: ["ui"] },
  { id: "ui", needs: ["links", "projects", "views", "find", "deps", "tests"] },
  { id: "activate", needs: ["review", "screen", "large", "verify"] },
];

it("keeps tasks with no links after the linked ones, in plan order", () => {
  const { boxes } = layout([
    { id: "one", needs: [] }, ...fan.map((n) => ({ ...n })), { id: "two", needs: [] },
    // 처음 순서로는 엇갈려서 다른 순서를 고르게 되는 가지
    { id: "p", needs: [] }, { id: "q", needs: ["p"] }, { id: "r", needs: ["q"] }, { id: "s", needs: ["q"] }, { id: "t", needs: ["s"] }, { id: "u", needs: ["p", "r"] },
  ], opts);
  const first = [...boxes.values()].filter((b) => b.layer === 0).sort((a, b) => a.y - b.y).map((b) => b.id);
  expect(first.slice(-2)).toEqual(["one", "two"]);
});

it("draws repeated dependencies once even when the edge crosses multiple layers", () => {
  const graph = layout([...fan, { id: "e", needs: ["d", "a", "a", "missing", "e"] }], opts);
  const incoming = graph.edges.filter(e => e.to === "e");
  expect(incoming.map(e => e.from)).toEqual(["d", "a"]);
});

it.each(["right", "down"] as const)("fits cells of different sizes without overlap and starts edges at each cell (%s)", (direction) => {
  const l = layout([
    { id: "a", needs: [] },
    { id: "table", needs: ["a"], width: 300, height: 260 }, { id: "b", needs: ["a"] }, { id: "c", needs: ["a"], height: 60 },
    { id: "d", needs: ["table", "b", "c"] },
  ], { ...opts, direction });
  const boxes = [...l.boxes.values()];
  for (const [i, p] of boxes.entries()) {
    expect(p.x >= 0 && p.y >= 0 && p.x + p.width <= l.width && p.y + p.height <= l.height).toBe(true);
    for (const q of boxes.slice(i + 1)) {
      expect(p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y).toBe(true);
    }
  }
  expect(l.boxes.get("table")).toMatchObject({ width: 300, height: 260 });
  for (const e of l.edges) {
    const from = l.boxes.get(e.from)!;
    const [x, y] = points(e.d)[0]!;
    expect(direction === "right" ? x : y).toBeCloseTo(direction === "right" ? from.x + from.width : from.y + from.height);
  }
});

type Point = [number, number];

/** 경로를 따라가는 점들. 곡선은 잘게 나눈다. */
function points(d: string): Point[] {
  const out: Point[] = [];
  for (const command of d.match(/[MLC][^MLC]*/g)!) {
    const p = command.slice(1).trim().split(/\s+/).map((pair) => pair.split(",").map(Number) as Point);
    if (!command.startsWith("C")) {
      out.push(p[0]!);
      continue;
    }
    const [a, b, c, e] = [out.at(-1)!, ...p] as [Point, Point, Point, Point];
    for (let i = 1; i <= 20; i++) {
      const t = i / 20;
      const mix = (k: 0 | 1) => (1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * b[k] + 3 * (1 - t) * t ** 2 * c[k] + t ** 3 * e[k];
      out.push([mix(0), mix(1)]);
    }
  }
  return out;
}

function checkRoutes(nodes: LayoutInput[], options: LayoutOptions) {
  const graph = layout(nodes, options);
  const right = options.direction === "right";
  const [deep, side] = right ? [0, 1] as const : [1, 0] as const;
  const boxes = [...graph.boxes.values()].map((b) => ({ id: b.id, low: [b.x, b.y] as Point, high: [b.x + b.width, b.y + b.height] as Point }));
  const byId = new Map(boxes.map((b) => [b.id, b]));
  expect(boxes).toHaveLength(nodes.length);
  for (const [i, a] of boxes.entries()) {
    expect(a.low[0] >= 0 && a.low[1] >= 0 && a.high[0] <= graph.width && a.high[1] <= graph.height).toBe(true);
    for (const b of boxes.slice(i + 1)) {
      expect(a.high[0] <= b.low[0] || b.high[0] <= a.low[0] || a.high[1] <= b.low[1] || b.high[1] <= a.low[1]).toBe(true);
    }
  }

  // 그린 선은 계획의 의존과 하나씩 짝이 맞는다
  const drawn = graph.edges.map((e) => `${e.from}>${e.to}`).sort();
  expect(drawn).toEqual(nodes.flatMap((n) => n.needs.map((dep) => `${dep}>${n.id}`)).sort());

  const ends = new Set<string>();
  for (const edge of graph.edges) {
    const line = points(edge.d);
    const from = byId.get(edge.from)!;
    const to = byId.get(edge.to)!;
    const first = line[0]!;
    const last = line.at(-1)!;
    expect(first[deep]).toBeCloseTo(from.high[deep]);
    expect(first[side] > from.low[side] && first[side] < from.high[side]).toBe(true);
    expect(last[deep]).toBeCloseTo(to.low[deep]);
    expect(last[side] > to.low[side] && last[side] < to.high[side]).toBe(true);
    if (options.line !== "flow") {
      // 화살표가 놓이는 마지막 구간은 곧다
      expect(line.at(-2)![side]).toBeCloseTo(last[side]);
      expect(last[deep] - line.at(-2)![deep]).toBeGreaterThanOrEqual(8 - 0.001);
    }
    // 선마다 드나드는 자리가 다르다
    for (const p of [first, last]) ends.add(p.map((v) => v.toFixed(2)).join());
    // 어떤 칸도 가로지르지 않는다. 두 점 사이가 칸보다 길 수 있어 그 사이도 본다.
    for (const [i, q] of line.slice(1).entries()) {
      const p = line[i]!;
      for (let t = 0; t <= 1; t += 0.05) {
        const [x, y] = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        const hit = boxes.find((b) => x > b.low[0] + 0.01 && x < b.high[0] - 0.01 && y > b.low[1] + 0.01 && y < b.high[1] - 0.01);
        expect(hit?.id, `${edge.from} → ${edge.to} crosses ${hit?.id}`).toBeUndefined();
      }
    }
  }
  expect(ends.size).toBe(graph.edges.length * 2);
  return graph;
}

/** 층 사이마다 선이 나가는 자리와 들어가는 자리 (옆 축) */
const gaps = (d: string, direction: "right" | "down") =>
  [...d.matchAll(/L(\S+) C\S+ \S+ \S+ L\S+ C\S+ \S+ (\S+)/g)].map((m) => [m[1]!, m[2]!].map((p) => Number(p.split(",")[direction === "right" ? 1 : 0])) as [number, number]);

describe.each(["right", "down"] as const)("routing %s", (direction) => {
  it("draws every dependency as its own line around the cards", () => {
    checkRoutes(branches, { direction, nodeWidth: 176, nodeHeight: 88, layerGap: direction === "right" ? 36 : 28, siblingGap: 12, pad: 12 });
  });

  it("flows between the layers in one curve that never turns back", () => {
    const deep = direction === "right" ? 0 : 1;
    const far = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, needs: ["a"] }));
    for (const nodes of [branches, reminders, [{ id: "a", needs: [] }, ...far]]) {
      const { edges } = checkRoutes(nodes, { direction, line: "flow", nodeWidth: 188, nodeHeight: 38, layerGap: direction === "right" ? 36 : 28, siblingGap: 14, pad: 20 });
      for (const e of edges) {
        const line = points(e.d);
        line.slice(1).forEach((p, i) => expect(p[deep], `${e.from} → ${e.to}`).toBeGreaterThanOrEqual(line[i]![deep] - 0.001));
      }
    }
  });

  it("keeps lines apart when every root feeds every sink", () => {
    const roots = Array.from({ length: 7 }, (_, i) => ({ id: String(i), needs: [] }));
    const sinks = roots.map(({ id }) => ({ id: `sink${id}`, needs: roots.map((root) => root.id) }));
    checkRoutes([...roots, ...sinks], { ...opts, direction });
  });

  it("lines up two tasks that both feed the same two tasks", () => {
    const { boxes } = checkRoutes([
      { id: "a", needs: [] }, { id: "b", needs: [] }, { id: "c", needs: ["a", "b"] }, { id: "d", needs: ["a", "b"] },
    ], { ...opts, direction });
    const side = direction === "right" ? "y" : "x";
    expect(boxes.get("c")![side]).toBe(boxes.get("a")![side]);
    expect(boxes.get("d")![side]).toBe(boxes.get("b")![side]);
  });

  // 예시 대시보드의 그래프. 멀리 가는 선(copy → ship)이 끝난 가지(load)를 넘어가고, 곧게 갈 선이 몇 px씩 꺾이던 모양이다.
  const reminders = [
    { id: "scope", needs: [] }, { id: "schema", needs: ["scope"] }, { id: "template", needs: ["scope"] },
    { id: "migrate", needs: ["schema"] }, { id: "send", needs: ["migrate", "template"], width: 234, height: 116 },
    { id: "load", needs: ["send"] }, { id: "retry", needs: ["send"] }, { id: "settings", needs: ["migrate"] },
    { id: "history", needs: ["migrate"] }, { id: "copy", needs: ["template"] },
    { id: "e2e", needs: ["retry", "settings", "history"] }, { id: "review", needs: ["retry", "settings"] },
    { id: "ship", needs: ["copy", "e2e", "review"] },
  ];

  const crossings = (nodes: LayoutInput[]) => {
    const { edges } = checkRoutes(nodes, { direction, nodeWidth: 188, nodeHeight: 50, layerGap: direction === "right" ? 36 : 28, siblingGap: 14, pad: 20 });
    const lines = edges.map((e) => points(e.d));
    const turn = (a: Point, b: Point, c: Point) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    const crosses = (p: Point[], q: Point[]) => p.slice(1).some((b, i) => q.slice(1).some((d, j) => {
      const [a, c] = [p[i]!, q[j]!];
      return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
    }));
    return lines.flatMap((p, i) => lines.slice(i + 1).filter((q) => crosses(p, q))).length;
  };

  it("leaves only the crossing the graph cannot avoid", () => {
    expect(crossings(reminders)).toBe(1);
  });

  it("does not settle for a crossing that another starting order avoids", () => {
    expect(crossings([
      { id: "a", needs: [] }, { id: "b", needs: ["a"] }, { id: "c", needs: ["b"] }, { id: "d", needs: ["b"] },
      { id: "e", needs: ["d"] }, { id: "f", needs: ["a", "c"] },
    ])).toBe(0);
  });

  it("turns every corner in a visible curve, however far the line goes sideways", () => {
    const sinks = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, needs: ["a", "b"] }));
    for (const nodes of [reminders, branches, [{ id: "a", needs: [] }, { id: "b", needs: [] }, ...sinks, { id: "end", needs: sinks.map((n) => n.id) }]]) {
      const { edges } = layout(nodes, { direction, nodeWidth: 188, nodeHeight: 50, layerGap: direction === "right" ? 36 : 28, siblingGap: 14, pad: 20 });
      for (const e of edges) {
        for (const [, start, ...rest] of e.d.matchAll(/(\S+) C(\S+) (\S+) (\S+)/g)) {
          const curve = [start!.replace(/^[ML]/, ""), ...rest].map((p) => p!.split(",").map(Number) as Point);
          for (const [p, q, r] of [curve, [...curve].reverse()] as Point[][]) {
            const [ux, uy, vx, vy] = [q![0] - p![0], q![1] - p![1], r![0] - q![0], r![1] - q![1]];
            const bend = Math.abs(ux * vy - uy * vx);
            if (bend > 0.01) expect((1.5 * Math.hypot(ux, uy) ** 3) / bend, `${e.from} → ${e.to}`).toBeGreaterThan(5.5);
          }
        }
      }
    }
  });

  it("draws a line straight instead of stepping it by a few pixels", () => {
    const { edges } = checkRoutes(reminders, { direction, nodeWidth: 188, nodeHeight: 50, layerGap: direction === "right" ? 36 : 28, siblingGap: 14, pad: 20 });
    for (const e of edges) {
      for (const [from, to] of gaps(e.d, direction)) {
        const step = Math.abs(to - from);
        if (step > 0.01) expect(step, `${e.from} → ${e.to}`).toBeGreaterThan(4);
      }
    }
  });
});

it("keeps a layout until a size, a need, or the direction changes", () => {
  const lay = keptLayout();
  const o: LayoutOptions = { nodeWidth: 188, nodeHeight: 50, layerGap: 36, siblingGap: 14, pad: 20 };
  const [a, b]: LayoutInput[] = [{ id: "a", needs: [] }, { id: "b", needs: ["a"], height: 80 }];
  const first = lay([a!, b!], o);
  expect(lay([a!, { ...b!, title: "새 제목" } as LayoutInput], { ...o })).toBe(first);
  const changes: [LayoutInput[], LayoutOptions][] = [[[a!, { ...b!, height: 90 }], o], [[a!, { ...b!, needs: [] }], o], [[a!, b!], { ...o, direction: "down" }]];
  for (const [nodes, options] of changes) expect(lay(nodes, options)).toEqual(layout(nodes, options));
});
