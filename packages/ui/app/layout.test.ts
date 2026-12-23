import { describe, expect, it } from "vitest";

import { layout, layersOf, type LayoutInput, type LayoutOptions } from "./layout.js";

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
    expect(ab.d.startsWith(`M${a.x + 50},${a.y + 40}`)).toBe(true);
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

it("assigns visible nodes to their longest dependency path", () => {
  expect(layersOf([
    { id: "end", needs: ["root", "mid", "missing"] },
    { id: "mid", needs: ["root"] },
    { id: "root", needs: ["root", "missing"] },
  ])).toEqual(new Map([["root", 0], ["mid", 1], ["end", 2]]));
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
    const start = direction === "right" ? [from.x + from.width, from.y + from.height / 2] : [from.x + from.width / 2, from.y + from.height];
    expect(e.d.startsWith(`M${start[0]},${start[1]} `)).toBe(true);
  }
});

type Point = [number, number];

// A quadratic corner ends at its last coordinate pair. Only L commands draw straight segments.
function segments(d: string) {
  let point: Point = [0, 0];
  let first: Point = point;
  let beforeLast: Point = point;
  const lines: { axis: number; at: number; low: number; high: number }[] = [];
  for (const command of d.match(/[MLQ][^MLQ]*/g)!) {
    const end = command.slice(1).trim().split(/\s+/).at(-1)!.split(",").map(Number) as Point;
    if (command.startsWith("M")) first = end;
    if (command.startsWith("L")) {
      const axis = point[0] === end[0] ? 0 : 1;
      const side = axis === 0 ? 1 : 0;
      if (point[axis] === end[axis] && point[side] !== end[side]) {
        lines.push({ axis, at: point[axis], low: Math.min(point[side], end[side]), high: Math.max(point[side], end[side]) });
      }
    }
    beforeLast = point;
    point = end;
  }
  return { lines, first, last: point, beforeLast };
}

function checkRoutes(nodes: LayoutInput[], options: LayoutOptions) {
  const graph = layout(nodes, options);
  const { nodeWidth, nodeHeight, direction } = options;
  const right = direction === "right";
  const boxes = [...graph.boxes.values()];
  expect(boxes).toHaveLength(nodes.length);
  expect(graph.edges).toHaveLength(nodes.reduce((total, n) => total + n.needs.length, 0));
  for (const [i, a] of boxes.entries()) {
    expect(a.x >= 0 && a.y >= 0 && a.x + nodeWidth <= graph.width && a.y + nodeHeight <= graph.height).toBe(true);
    for (const b of boxes.slice(i + 1)) {
      expect(Math.abs(a.x - b.x) >= nodeWidth || Math.abs(a.y - b.y) >= nodeHeight).toBe(true);
    }
  }
  const paths = graph.edges.map(edge => ({ ...edge, ...segments(edge.d) }));
  for (const [i, a] of paths.entries()) {
    const start = graph.boxes.get(a.from)!;
    const end = graph.boxes.get(a.to)!;
    const { first, last, beforeLast } = a;
    expect(first[0]).toBeCloseTo(start.x + nodeWidth * (right ? 1 : 0.5));
    expect(first[1]).toBeCloseTo(start.y + nodeHeight * (right ? 0.5 : 1));
    expect(last[0]).toBeCloseTo(end.x + nodeWidth * (right ? 0 : 0.5));
    expect(last[1]).toBeCloseTo(end.y + nodeHeight * (right ? 0.5 : 0));
    const depth = right ? 0 : 1;
    expect(last[depth] - beforeLast[depth]).toBeGreaterThanOrEqual(8 - 0.001);

    for (const line of a.lines) {
      for (const box of boxes) {
        const [cross, along] = line.axis === 0 ? [box.x, box.y] : [box.y, box.x];
        const [width, length] = line.axis === 0 ? [nodeWidth, nodeHeight] : [nodeHeight, nodeWidth];
        if (line.at <= cross || line.at >= cross + width) continue;
        expect(line.high <= along || line.low >= along + length, `${a.from} → ${a.to} crosses ${box.id}`).toBe(true);
      }
    }
    for (const b of paths.slice(i + 1)) {
      if (a.from === b.from || a.to === b.to) continue;
      for (const x of a.lines) for (const y of b.lines) {
        if (x.axis !== y.axis || Math.abs(x.at - y.at) >= 4 - 0.001) continue;
        const overlap = Math.min(x.high, y.high) - Math.max(x.low, y.low);
        expect(overlap, `${a.from} → ${a.to} overlaps ${b.from} → ${b.to}`).toBeLessThanOrEqual(0.001);
      }
    }
  }
  return right ? graph.width : graph.height;
}

describe.each(["right", "down"] as const)("routing %s", direction => {
  it("keeps 24 branches apart without widening the layer gaps", () => {
    const layerGap = direction === "right" ? 32 : 28;
    const length = checkRoutes(branches, { direction, nodeWidth: 176, nodeHeight: 88, layerGap, siblingGap: 12, pad: 12 });
    expect(length).toBe(direction === "right" ? 1032 : 576);
  });

  it("widens a dense gap for separate bends and arrowheads", () => {
    const roots = Array.from({ length: 7 }, (_, i) => ({ id: String(i), needs: [] }));
    const sinks = roots.map(({ id }) => ({ id: `sink${id}`, needs: roots.map(root => root.id) }));
    const length = checkRoutes([...roots, ...sinks], { ...opts, direction, radius: 16 });
    const depth = direction === "right" ? opts.nodeWidth : opts.nodeHeight;
    expect(length).toBeGreaterThan(2 * (opts.pad + depth) + opts.layerGap);
  });
});
