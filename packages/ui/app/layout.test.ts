import { describe, expect, it } from "vitest";

import { layout, type LayoutOptions } from "./layout.js";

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
