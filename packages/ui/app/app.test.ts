import { describe, expect, it } from "vitest";

import { pickDirection, selectionIn, targetOf, tickLabel, ticksFor } from "./app.js";
import { projectLabels } from "./format.js";

describe("project picker", () => {
  it("adds only enough parent directories to distinguish each checkout", () => {
    expect(projectLabels(["/repo", "/tmp/repo", "/a/work/repo", "/b/work/repo", "/a/other"])).toEqual([
      "/repo", "tmp/repo", "a/work/repo", "b/work/repo", "other",
    ]);
  });

  it("distinguishes Windows worktrees across directories and drives", () => {
    expect(projectLabels(["C:\\work\\repo", "D:\\work\\repo", "C:\\dev\\repo", "C:\\unique\\"])).toEqual([
      "C:\\work\\repo", "D:\\work\\repo", "dev\\repo", "unique",
    ]);
  });
});

const map = (graph?: string) => ({ ...(graph ? { graph } : {}), startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [], pace: "stop" as const });

describe("map view selection", () => {
  it("belongs to the shown project and graph: switching either starts fresh", () => {
    expect(targetOf(map("build"), { cwd: "/a" })).toBe(targetOf({ ...map("build"), duration: 30 }, { cwd: "/a" }));
    expect(targetOf(map("build"), { cwd: "/a" })).not.toBe(targetOf(map("build"), { cwd: "/b" }));
    expect(targetOf(map("build"), { cwd: "/a" })).not.toBe(targetOf(map(), { cwd: "/a" }));
  });

  it("starts fresh when a plan replaces a graph with the same name", () => {
    const original = map("build");
    expect(targetOf({ ...original, planId: "a" }, { cwd: "/a" })).not.toBe(targetOf({ ...original, planId: "b" }, { cwd: "/a" }));
    const replacement = { ...original, startedAt: "2026-12-01T00:01:00Z" };
    expect(targetOf(original, { cwd: "/a" })).not.toBe(targetOf(replacement, { cwd: "/a" }));
  });

  it("keeps the latest node data until the node disappears, is removed or is recreated", () => {
    const picked = { id: "b", origin: 0 };
    const updated = { ...picked, status: "running" };
    const removed = { ...picked, removed: 1 };
    expect(selectionIn([updated], picked)).toBe(updated);
    expect(selectionIn([updated], null)).toBeNull();
    expect(selectionIn([], picked)).toBeNull();
    expect(selectionIn([removed], picked)).toBeNull();
    expect(selectionIn([removed], removed)).toBe(removed);
    expect(selectionIn([{ id: "b", origin: 2 }], picked)).toBeNull();
  });
});

describe("map view sizing", () => {
  it("keeps the left-to-right graph unless it would shrink too much, then turns it top to bottom if that is narrower", () => {
    expect(pickDirection(0, { width: 2000 }, { width: 500 })).toBe("right");
    expect(pickDirection(900, { width: 1000 }, { width: 600 })).toBe("right");
    expect(pickDirection(400, { width: 1000 }, { width: 600 })).toBe("down");
    expect(pickDirection(400, { width: 600 }, { width: 900 })).toBe("right");
    // 옆으로 보던 그래프는 조금 더 길어져도 돌리지 않는다
    expect(pickDirection(650, { width: 1000 }, { width: 600 })).toBe("down");
    expect(pickDirection(650, { width: 1000 }, { width: 600 }, "right")).toBe("right");
    expect(pickDirection(550, { width: 1000 }, { width: 600 }, "right")).toBe("down");
  });

  it("spaces timeline ticks by the axis width, labelled in whole units", () => {
    expect(ticksFor(250, 230)).toEqual([0, 120, 240]);
    expect(ticksFor(250, 1000).length).toBeGreaterThan(5);
    expect(ticksFor(7, 0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // 간격이 실행 시간보다 길면 끝 시각을 눈금으로: 좁은 축에도 소요 시간이 남는다
    expect(ticksFor(250, 160)).toEqual([0, 250]);
    expect(tickLabel(250.4)).toBe("4m 10s");
    expect([0, 30, 60, 90, 3600, 5400].map(tickLabel)).toEqual(["0s", "30s", "1m", "1m 30s", "1h", "1h 30m"]);
  });
});
