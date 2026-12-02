import { describe, expect, it } from "vitest";

import { selectionIn, targetOf } from "./app.js";

const map = (graph?: string) => ({ ...(graph ? { graph } : {}), startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [], pace: "stop" }) as never;

describe("map view selection", () => {
  it("belongs to the shown project and graph: switching either starts fresh", () => {
    expect(targetOf(map("build"), { cwd: "/a" })).toBe(targetOf(map("build"), { cwd: "/a" }));
    expect(targetOf(map("build"), { cwd: "/a" })).not.toBe(targetOf(map("build"), { cwd: "/b" }));
    expect(targetOf(map("build"), { cwd: "/a" })).not.toBe(targetOf(map(), { cwd: "/a" }));
  });

  it("counts only a node that is in the shown list", () => {
    expect(selectionIn([{ id: "a" }, { id: "b" }], "b")).toBe("b");
    // 지워졌거나 숨긴 노드: 고른 것이 없는 것과 같다 (전체가 흐려지지 않는다)
    expect(selectionIn([{ id: "a" }], "b")).toBeNull();
    expect(selectionIn([{ id: "a" }], null)).toBeNull();
  });
});
