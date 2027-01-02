import { describe, expect, it } from "vitest";
import type { Event, TimedEvent } from "./events.js";
import { buildMapData } from "./map.js";
import { pastMap, runsOf } from "./runs.js";
import type { GraphSpec } from "./types.js";

const at = (s: number) => new Date(Date.parse("2026-12-01T00:00:00Z") + s * 1000).toISOString();
const log = (...events: Event[]): TimedEvent[] => events.map((e, i) => ({ ...e, ts: at(i) }));
const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const plan = (n: number, nodes: GraphSpec["nodes"], title?: string): Event => ({ type: "plan", planId: id(n), source: "mshr.yaml", graph: { version: 1, ...(title ? { title } : {}), nodes } });
const ran = (node: string, status: "succeeded" | "failed", summary: string): Event[] => [
  { type: "start", id: node, key: "k" },
  { type: "finish", id: node, key: "k", status, outputHash: "h", summary },
];

const two: GraphSpec["nodes"] = { build: { run: "build" }, review: { title: "Review it", agent: "look", needs: ["build"] } };

describe("runsOf", () => {
  it("lists every plan that did something, with the request and how it ended", () => {
    const events = log(
      plan(1, { test: { title: "Test it", run: "test" } }, "Fix the parser"), ...ran("test", "failed", "exit 1\n3 failed"),
      plan(2, two), // 돌리지 않고 고쳐 다시 올린 계획
      plan(3, two, "Ship the parser"), ...ran("build", "succeeded", "ok"),
      { type: "ready", id: "review", key: "k" },
      { type: "claim", id: "review", token: "t" },
    );
    expect(runsOf(events, "parser")).toEqual([
      { planId: id(1), graph: "parser", title: "Fix the parser", source: "mshr.yaml", startedAt: at(0), updatedAt: at(2), state: "failed", detail: "Test it: 3 failed", done: 0, total: 1, stages: [["failed"]], past: true },
      { planId: id(3), graph: "parser", title: "Ship the parser", source: "mshr.yaml", startedAt: at(4), updatedAt: at(8), state: "working", handsOnly: true, detail: "Review it", done: 1, total: 2, stages: [["done"], ["working"]] },
    ]);
    // 명령이 함께 돌고 있으면 에이전트가 쉬어도 일은 나아간다.
    const both = log(plan(1, { build: { run: "build" }, review: { agent: "look" } }), { type: "start", id: "build", key: "k" }, { type: "ready", id: "review", key: "k" }, { type: "claim", id: "review", token: "t" });
    expect(runsOf(both)[0]).not.toHaveProperty("handsOnly");
    const finished = [...events, ...log({ type: "finish", id: "review", key: "k", claim: "t", status: "succeeded", outputHash: "h", summary: "## Result\nNo regressions.\nDetails" })];
    expect(runsOf(finished)[1]).toMatchObject({ graph: "", state: "done", detail: "No regressions.", done: 2 });
  });

  it("says when the user has to answer, and when a run was cut short", () => {
    const ask = log(plan(1, { ok: { approve: "Publish 1.0?" } }), { type: "ready", id: "ok", key: "k", ask: "a" });
    expect(runsOf(ask)[0]).toMatchObject({ state: "user", detail: "Publish 1.0?" });
    const cut = log(plan(1, two), ...ran("build", "succeeded", "ok"), { type: "stop" });
    expect(runsOf(cut)[0]).toMatchObject({ state: "stopped", done: 1, total: 2 });
  });

  it("does not replay earlier plans it already knows", () => {
    const events = log(plan(1, two), ...ran("build", "succeeded", "ok"), plan(2, two));
    const known = runsOf(events);
    expect(known[0]).toMatchObject({ state: "stopped", past: true });
    expect(runsOf(events, undefined, known)[0]).toBe(known[0]);
    expect(runsOf(events, undefined, known)[1]).not.toBe(known[1]);
  });
});

describe("pastMap", () => {
  it("opens an earlier run as it was left, with nothing running or waiting for an answer", () => {
    const events = log(
      plan(1, { ...two, ok: { approve: "Go?" } }), ...ran("build", "succeeded", "ok"),
      { type: "ready", id: "ok", key: "k", ask: "a" }, { type: "ready", id: "review", key: "k" }, { type: "claim", id: "review", token: "t" },
      plan(2, two, "Next"),
    );
    const map = pastMap(events, undefined, id(1))!;
    expect(map).toMatchObject({ planId: id(1), past: true, pace: "stop", state: "stopped", duration: 5 });
    expect(Object.fromEntries(map.nodes.map((n) => [n.id, n.phase]))).toEqual({ build: "done", review: "pending", ok: "pending" });
    expect(map.nodes.some((n) => n.ask || n.segments.some((s) => s.end === undefined))).toBe(false);
    expect(pastMap(events, undefined, id(2))).toBeUndefined();
    expect(pastMap(events, undefined, id(9))).toBeUndefined();
    expect(buildMapData(events)).toMatchObject({ planId: id(2), title: "Next" });
  });
});
