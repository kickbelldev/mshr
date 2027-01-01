import { afterEach, describe, expect, it } from "vitest";

import type { RunItem } from "../src/contract.js";
import { inChat, MapState, replyText } from "./bridge.js";
import { BOOKS } from "./languages.js";
import { speak } from "./words.js";

const run = (cwd: string, extra: Partial<RunItem> = {}): RunItem => ({
  cwd, graph: "", planId: "p1", startedAt: "2026-12-01T00:00:00Z", updatedAt: new Date().toISOString(), state: "done", done: 1, total: 1, stages: [["done"]], ...extra,
});

const map = { source: "x", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [] };

afterEach(() => speak({}));

describe("MapState", () => {
  it("keeps the map but suspends live status on a failed refresh, then recovers", () => {
    const s = new MapState();
    const ok = { structuredContent: { cwd: "/a", graph: "", live: true, map: map as never } };
    s.take(ok);
    const failed = s.take({ isError: true, structuredContent: { error: "offline" } });
    expect(failed).toMatchObject({ live: false, map, again: 10000 });
    expect(failed.message).toMatch(/Last updated.*Retrying/);
    expect(s.take(ok)).toMatchObject({ live: true, message: undefined, again: 3000 });
  });

  it("retries the graph the server selected on a map read error", () => {
    const s = new MapState();
    s.open(run("/chosen"));
    const nextQuery = { cwd: "/chosen", graph: "build" };
    const r = s.take({ isError: true, structuredContent: { error: "unreadable", nextQuery } });
    expect(s.args).toEqual(nextQuery);
    expect(r.again).toBe(10000);
  });

  it("follows the shown project and its graph, and polls while live", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: false, graph: "build", live: true, map: map as never } });
    expect(r).toMatchObject({ live: true, again: 3000, message: undefined });
    expect(s.args).toEqual({ cwd: "/a", graph: "build" });
  });

  it("takes only the target from the agent's mshr_map result, which has no map data", () => {
    const s = new MapState();
    s.aim({ content: [{ type: "text", text: "1 nodes: 1 pending" }], structuredContent: { cwd: "/a", picked: false, graph: "build" } });
    expect(s.args).toEqual({ cwd: "/a", graph: "build" });
  });

  it("keeps the host's text to show when the screen cannot read the map itself", () => {
    const s = new MapState();
    s.heard({ content: [{ type: "text", text: "9 nodes: 3 claimed" }], structuredContent: { cwd: "/a", picked: true, graph: "" } });
    expect(s.args).toEqual({ cwd: "/a", graph: "" });
    expect(s.unreadable({ code: -32601, message: "tools/call is not allowed" })).toBe("Could not read the map data from this app (tools/call is not allowed).\n\n9 nodes: 3 claimed");
    s.open(run("/b"));
    expect(s.unreadable(new Error("no answer to tools/call"))).toBe("Could not read the map data from this app (no answer to tools/call).");
  });

  it("drops the last map on a host target change, even when the next read fails", () => {
    const s = new MapState();
    s.take({ structuredContent: { cwd: "/a", graph: "", map: map as never } });
    s.heard({ structuredContent: { cwd: "/a", graph: "" } });
    expect(s.view.map).toBe(map);
    s.heard({ structuredContent: { cwd: "/b", graph: "" }, content: [{ type: "text", text: "B status" }] });
    expect(s.view.map).toBeNull();
    expect(s.failed(new Error("denied"))).toBe(10000);
    expect(s.view.message).toContain("B status");
    const r = s.take({ isError: true, content: [{ type: "text", text: "offline" }] });
    expect(r).toMatchObject({ map: null, again: 10000 });
    expect(r.message).toContain("offline");
    expect(r.message).toContain("B status");
    s.take({ isError: true, structuredContent: { cwd: "/a", graph: "stale", error: "failed" } });
    expect(s.args).toEqual({ cwd: "/b", graph: "" });
    expect(s.view.message).toContain("B status");
    s.take({ structuredContent: { cwd: "/b", graph: "", map: map as never } });
    s.open(run("/c"));
    expect(s.view.map).toBeNull();
  });

  it("preserves the rendered target until an omitted argument resolves", () => {
    const s = new MapState();
    s.take({ structuredContent: { cwd: "/a", graph: "build", map: map as never } });
    s.target({ cwd: "/a" });
    expect(s.view.target).toEqual({ cwd: "/a", graph: "build" });
    expect(s.view.map).toBe(map);
    s.heard({ structuredContent: { cwd: "/a", graph: "build" } });
    expect(s.view.map).toBe(map);
    s.target({});
    expect(s.view.target?.cwd).toBe("/a");
    s.heard({ structuredContent: { cwd: "/b", graph: "build" } });
    expect(s.view.map).toBeNull();
  });

  it.each(["build", ""])("keeps looking for a project with requested graph %j", (graph) => {
    const s = new MapState();
    const empty = { structuredContent: { cwd: "/plugin", picked: false, graph, error: "No graph" } };
    s.heard(empty);
    expect(s.args).toEqual({ graph });
    expect(s.take(empty).again).toBe(5000);
    expect(s.args).toEqual({ graph });
    s.take({ structuredContent: { cwd: "/new", picked: false, graph, map: map as never } });
    expect(s.view.target).toEqual({ cwd: "/new", graph });
  });

  it("uses the next query supplied by the server independently of display metadata", () => {
    const s = new MapState();
    s.heard({ structuredContent: { cwd: "/fallback", graph: "", nextQuery: { graph: "build" }, error: "waiting" } });
    expect(s.args).toEqual({ graph: "build" });
  });

  it("keeps discovering a graph until the server identifies one", () => {
    const s = new MapState();
    const empty = { structuredContent: { cwd: "/new", picked: true, graph: null, open: true, error: "No graph yet" } };
    s.heard(empty);
    expect(s.args).toEqual({ cwd: "/new" });
    expect(s.take(empty).again).toBe(10000);
    expect(s.args).toEqual({ cwd: "/new" });
    s.take({ structuredContent: { cwd: "/new", graph: "build", map: map as never } });
    expect(s.args).toEqual({ cwd: "/new", graph: "build" });
  });

  it("keeps the target and a message when there is no graph", () => {
    const s = new MapState();
    s.open(run("/b"));
    const r = s.take({ content: [{ type: "text", text: "boom" }], structuredContent: { cwd: "/b", picked: true, error: "boom" } });
    expect(r).toMatchObject({ map: null, message: "boom", again: 0 });
    expect(s.args.cwd).toBe("/b");
  });

  it("says in its own words that there is no graph, and leaves other errors as they came", () => {
    const absent = { structuredContent: { cwd: "/new", picked: true, graph: null, absent: true, open: true, error: "No msh graph in /new yet. run msh plan" } };
    const s = new MapState();
    speak(BOOKS.ko, "ko");
    s.heard(absent);
    expect(s.view.message).toContain("이 폴더에는 아직 지도가 없어요: /new");
    expect(s.take(absent).message).toContain("이 폴더에는 아직 지도가 없어요: /new");
    expect(s.take({ structuredContent: { cwd: "/new", picked: true, error: "boom" } }).message).toBe("boom");
  });

  it("does not latch onto the fallback folder", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/plugin/cache", picked: false, error: "No msh graph" } });
    expect(s.args).toEqual({});
    expect(r.again).toBe(5000);
  });

  it("asks for the default graph again instead of letting the server switch to the recent one", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: true, graph: "", open: true, map: map as never } });
    expect(s.args).toEqual({ cwd: "/a", graph: "" });
    expect(r.again).toBe(10000); // 시작 전 노드가 있으면 덜 자주 다시 읽는다
  });

  it("shows a map error and reads again later", () => {
    const s = new MapState();
    const r = s.take({ structuredContent: { cwd: "/a", picked: true, graph: "", open: true, error: "Could not build the map: too big" } });
    expect(r).toMatchObject({ map: null, message: "Could not build the map: too big", again: 10000 });
  });

  it("lets only the latest read change the screen, even for the same graph", () => {
    const s = new MapState();
    const first = s.reads.ask(); // 지난 실행을 읽는 조회
    const second = s.reads.ask(); // 다시 실행한 뒤의 조회
    expect(s.reads.current(second)).toBe(true);
    expect(s.reads.current(first)).toBe(false); // 늦게 온 succeeded는 버린다
  });

  it("drops reads sent before a project switch or a result from the host", () => {
    const s = new MapState();
    const a = s.reads.ask();
    s.open(run("/b"));
    expect(s.reads.current(a)).toBe(false);
    const b = s.reads.ask();
    s.reads.supersede();
    expect(s.reads.current(b)).toBe(false);
  });

  it("holds on to an earlier run, but follows the current one when its plan changes", () => {
    const s = new MapState();
    s.open(run("/a", { graph: "build" }));
    expect(s.args).toEqual({ cwd: "/a", graph: "build" });
    s.take({ structuredContent: { cwd: "/a", graph: "build", map: map as never } });
    s.list();
    s.open(run("/a", { graph: "build", planId: "old", past: true }));
    expect(s.args).toEqual({ cwd: "/a", graph: "build", plan: "old" });
    // 같은 그래프라도 다른 계획이면 보던 지도를 지난 실행인 것처럼 남기지 않는다.
    expect(s.view.map).toBeNull();
  });

  it("reads the list again soon only while something is really moving", () => {
    const s = new MapState();
    const take = (...runs: RunItem[]) => s.takeRuns({ structuredContent: { runs } });
    expect(take(run("/a", { state: "working" }), run("/b"))).toBe(3000);
    expect(take(run("/a", { state: "working", updatedAt: "2026-01-01T00:00:00Z" }))).toBe(10000);
    expect(take()).toBe(5000);
    take(run("/a"));
    expect(s.takeRuns({ isError: true })).toBe(10000);
    expect(s.runs).toHaveLength(1);
    expect(s.runsMessage).toContain("Could not read");
  });
});

describe("replyText", () => {
  it("puts the answer in the chat in the language of the screen", () => {
    const reply = { kind: "approve", node: "ship", ask: "a1", text: "" } as const;
    expect(replyText(reply, "Ship it?")).toBe('On the mshr map I approved "Ship it?".\n\nmshr already recorded this. If you lead this graph, continue with msh wait.');
    expect(replyText({ ...reply, choice: "tabs", text: "smaller" }, "Which?")).toMatch(/^On the mshr map I picked "tabs" and approved "Which\?": smaller\n/);
    speak(BOOKS.ko, "ko");
    expect(replyText({ ...reply, text: "좋아요" }, "Ship it?")).toMatch(/^mshr 지도의 "Ship it\?"에 승인으로 답했어요: 좋아요\n\n.*msh wait/);
  });
});

describe("inChat", () => {
  it("is true only where the view grows with its content", () => {
    expect(inChat({ displayMode: "inline" })).toBe(true);
    expect(inChat({ displayMode: "inline", containerDimensions: { maxHeight: 800 } })).toBe(true);
    expect(inChat({ displayMode: "inline", containerDimensions: { height: 900 } })).toBe(false);
    expect(inChat({ displayMode: "fullscreen" })).toBe(false);
    expect(inChat({})).toBe(false);
  });
});
