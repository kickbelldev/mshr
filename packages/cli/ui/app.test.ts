import { describe, expect, it } from "vitest";

import { selectionIn, targetOf } from "./app.js";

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
