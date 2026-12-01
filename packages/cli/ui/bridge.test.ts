import { describe, expect, it } from "vitest";

import { MapState } from "./bridge.js";

const map = { source: "x", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [] };

describe("MapState", () => {
  it("follows the shown project and its graph, and polls while live", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: false, graph: "build", live: true, projects: ["/a", "/b"] }, _meta: { "mshr/map": map as never } });
    expect(r).toMatchObject({ live: true, again: 3000, message: undefined });
    expect(s.args).toEqual({ cwd: "/a", graph: "build" });
    expect(s.projects).toEqual(["/a", "/b"]);
  });

  it("keeps the project list and a message when there is no graph", () => {
    const s = new MapState();
    s.pick("/b");
    const r = s.take({ content: [{ type: "text", text: "boom" }], structuredContent: { cwd: "/b", picked: true, error: "boom", projects: ["/a", "/b"] } });
    expect(r).toMatchObject({ map: null, message: "boom", again: 0 });
    expect(s.projects).toEqual(["/a", "/b"]);
    expect(s.args.cwd).toBe("/b");
  });

  it("does not latch onto the fallback folder", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/plugin/cache", picked: false, error: "No msh graph" } });
    expect(s.args).toEqual({});
    expect(r.again).toBe(5000);
  });

  it("asks for the default graph again instead of letting the server switch to the recent one", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: true, graph: "", open: true }, _meta: { "mshr/map": map as never } });
    expect(s.args).toEqual({ cwd: "/a", graph: "" });
    expect(r.again).toBe(10000); // 시작 전 노드가 있으면 덜 자주 다시 읽는다
  });

  it("shows a map error and reads again later", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: true, graph: "", open: true, error: "Could not build the map: too big" } });
    expect(r).toMatchObject({ map: null, message: "Could not build the map: too big", again: 10000 });
  });

  it("counts project switches so late answers can be dropped", () => {
    const s = new MapState();
    const before = s.gen;
    s.pick("/b");
    expect(s.gen).toBe(before + 1);
  });
});
