import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { buildMapData, paceOf, phaseOf, type NodePhase } from "./map.js";
import { patchGraph } from "./patch.js";
import { Store } from "./store.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-map-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("buildMapData", () => {
  it("separates requested tiers from the inherited runner settings", () => {
    store.append({ type: "plan", graph: { version: 1, runner: "codex", teams: { writers: {} }, nodes: {
      review: { agent: "review", model: "fast", skills: ["pdf"] },
      write: { agent: "write", model: "fast", team: "writers" },
    } } });
    const [review, write] = buildMapData(store.events())!.nodes;
    expect(review).toMatchObject({ skills: ["pdf"], runner: "codex", model: "fast", modelEnv: { MSHR_REASONING_EFFORT: "low" } });
    expect(write).toMatchObject({ runner: "host", model: "fast" });
    expect(write).not.toHaveProperty("modelEnv");
  });

  it("records a new origin when a patch removes and re-adds the same ID", () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "old" }, b: { agent: "keep" } } } });
    patchGraph(store, [{ op: "remove", id: "a" }, { op: "add", id: "a", node: { agent: "new" } }]);
    const { nodes } = buildMapData(store.events())!;
    expect(nodes.find((n) => n.id === "a")).toMatchObject({ text: "new", origin: 1 });
    expect(nodes.find((n) => n.id === "b")).toMatchObject({ origin: 0 });
  });

  it("carries the client recorded with each claim, and only on that attempt", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "look" } } } });
    for (const client of ["claude-code", "codex", undefined]) {
      await runWorker(store, { pollMs: 20 });
      const task = claimNext(store, client ? { client } : {})!;
      completeAgent(store, "a", { claim: task.claim!, summary: "ok" });
      patchGraph(store, [{ op: "rerun", id: "a" }]);
    }
    const [a] = buildMapData(store.events())!.nodes;
    const work = a!.segments.filter((s) => s.kind === "work");
    expect(work.map((s) => s.client)).toEqual(["claude-code", "codex", undefined]);
    expect(a!.segments.filter((s) => s.kind === "wait").every((s) => !("client" in s))).toBe(true);
  });

  it("turns the event log into per-node segments, edits and final status", async () => {
    store.append({
      type: "plan",
      graph: { version: 1, nodes: { a: { run: "echo a", inputs: [] }, review: { agent: "look", needs: ["a"] }, gone: { run: "exit 1" } } },
      source: "mshr.yaml",
    });
    await runWorker(store);
    const t = claimNext(store)!;
    completeAgent(store, "review", { claim: t.claim!, summary: "fine" });
    patchGraph(store, [{ op: "remove", id: "gone" }, { op: "add", id: "late", node: { run: "echo late" } }]);
    await runWorker(store);
    store.append({ type: "reset" });
    await runWorker(store);

    const data = buildMapData(store.events())!;
    const by = Object.fromEntries(data.nodes.map((n) => [n.id, n]));
    expect(data.source).toBe("mshr.yaml");
    expect(by.a!.segments.map((s) => s.kind)).toEqual(["run", "cache"]);
    expect(by.review!.segments.map((s) => s.kind)).toEqual(["wait", "work", "cache"]);
    expect(by.review!.segments[1]!.summary).toBe("fine");
    expect(by.gone).toMatchObject({ status: "removed", removed: 1 });
    expect(by.late).toMatchObject({ origin: 1, status: "succeeded" });
    expect(data.patches).toHaveLength(1);
    expect(data.patches[0]).toMatchObject({ ops: ["remove", "add"], added: ["late"], removed: ["gone"] });
  });

  it("measures open spans up to the read, and closed ones by their events", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    const events = [
      { type: "plan", ts: ts(0), graph: { version: 1, nodes: { a: { run: "sleep 100" } } } },
      { type: "start", ts: ts(1), id: "a", key: "k" },
    ] as never[];
    // 도는 중: 10초, 60초에 읽으면 경과 시간과 열린 막대의 끝이 그만큼 자란다
    expect(buildMapData(events, undefined, t0 + 10_000)!.duration).toBe(10);
    expect(buildMapData(events, undefined, t0 + 60_000)!.duration).toBe(60);
    // 끝났으면 마지막 이벤트까지 (나중에 읽어도 그대로)
    const done = [...events, { type: "finish", ts: ts(5), id: "a", status: "succeeded", exitCode: 0, summary: "exit 0" }] as never[];
    expect(buildMapData(done, undefined, t0 + 60_000)!.duration).toBe(5);
  });

  it("closes spans that a rerun ended, so a finished graph stops its clock", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    // 에이전트가 맡은 노드를 msh rerun이 거두고, 다시 맡아 6초에 끝낸다
    const events = [
      { type: "plan", ts: ts(0), graph: { version: 1, nodes: { r: { agent: "review" } } } },
      { type: "ready", ts: ts(1), id: "r" },
      { type: "claim", ts: ts(2), id: "r", token: "t1" },
      { type: "requeue", ts: ts(3), ids: ["r"] },
      { type: "ready", ts: ts(3), id: "r" },
      { type: "claim", ts: ts(4), id: "r", token: "t2" },
      { type: "finish", ts: ts(6), id: "r", claim: "t2", status: "succeeded", summary: "ok" },
    ] as never[];
    const data = buildMapData(events, undefined, t0 + 90_000)!;
    expect(data.duration).toBe(6);
    expect(data.nodes[0]!.segments.every((s) => s.end !== undefined)).toBe(true);
    expect(data.pace).toBe("stop");
  });

  it("keeps a command's span open across a reset, as the command keeps running", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    // 도는 중에 msh run을 다시 불렀다(reset): 명령은 계속 돌고 5초에 끝난다
    const events = [
      { type: "plan", ts: ts(0), graph: { version: 1, nodes: { a: { run: "sleep 4" } } } },
      { type: "start", ts: ts(1), id: "a", key: "k" },
      { type: "reset", ts: ts(2) },
      { type: "finish", ts: ts(5), id: "a", status: "succeeded", exitCode: 0, summary: "exit 0" },
    ] as never[];
    const a = buildMapData(events, undefined, t0 + 60_000)!.nodes[0]!;
    expect(a.segments).toMatchObject([{ kind: "run", start: 1, end: 5, status: "succeeded" }]);
    // reset 직후 읽으면 아직 도는 중이다
    const mid = buildMapData(events.slice(0, 3), undefined, t0 + 3_000)!;
    expect(mid.nodes[0]!.segments[0]!.end).toBeUndefined();
    expect(mid.duration).toBe(3);
  });

  it("draws only what the node state accepted: a stale finish or an edit that requeues work", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    const graph = { version: 1, nodes: { a: { run: "sleep 9", inputs: [] }, r: { agent: "review" } } };
    const events = [
      { type: "plan", ts: ts(0), graph },
      { type: "start", ts: ts(1), id: "a", key: "k2" },
      // 이전 실행(k1)의 늦은 finish: 상태가 받지 않으니 지금 도는 막대에 붙지 않는다
      { type: "finish", ts: ts(2), id: "a", key: "k1", status: "failed", exitCode: 1, summary: "old" },
      { type: "ready", ts: ts(1), id: "r" },
      { type: "claim", ts: ts(2), id: "r", token: "t", by: "m1" },
      // 그래프 수정이 맡은 노드를 다시 평가: 맡은 작업은 여기서 끝난다
      { type: "patch", ts: ts(3), graph, ops: [{ op: "rerun", id: "r" }], reset: ["r"] },
    ] as never[];
    const data = buildMapData(events, undefined, t0 + 10_000)!;
    const by = Object.fromEntries(data.nodes.map((n) => [n.id, n]));
    expect(by.a!.segments).toEqual([{ kind: "run", start: 1, status: "running" }]);
    expect(by.r!.status).toBe("pending");
    expect(by.r!.segments).toEqual([
      { kind: "wait", start: 1, end: 2, status: "waiting" },
      { kind: "work", start: 2, end: 3, status: "stopped", by: "m1" },
    ]);
  });

  it("names how each attempt ended, so a replaced attempt is not shown as running", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    // 에이전트가 맡았는데 재실행(requeue)이 들어오고, 새 시도가 성공한다
    const events = [
      { type: "plan", ts: ts(0), graph: { version: 1, nodes: { r: { agent: "review" } } } },
      { type: "ready", ts: ts(1), id: "r" },
      { type: "claim", ts: ts(2), id: "r", token: "t1" },
      { type: "requeue", ts: ts(3), ids: ["r"] },
      { type: "ready", ts: ts(4), id: "r" },
      { type: "claim", ts: ts(5), id: "r", token: "t2" },
      { type: "finish", ts: ts(7), id: "r", claim: "t2", status: "succeeded", summary: "ok" },
    ] as never[];
    const segs = buildMapData(events, undefined, t0 + 60_000)!.nodes[0]!.segments;
    expect(segs.filter((s) => s.kind === "work").map((s) => s.status)).toEqual(["stopped", "succeeded"]);
  });

  it("gives the summary of the attempt behind the current status only, and keeps waiting apart from results", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    const graph = { version: 1, nodes: { a: { run: "npm test" }, r: { agent: "review" } } };
    const events = [
      { type: "plan", ts: ts(0), graph },
      { type: "start", ts: ts(1), id: "a", key: "k" },
      { type: "finish", ts: ts(2), id: "a", key: "k", status: "succeeded", exitCode: 0, summary: "all passed", result: { ok: 1 } },
      // 다시 돌기 시작: 지난 시도의 요약은 지금 실행의 것이 아니다
      { type: "start", ts: ts(3), id: "a", key: "k" },
      // 대기에서 바로 msh done: 기다린 시간은 성공 구간이 아니다
      { type: "ready", ts: ts(1), id: "r" },
      { type: "claim", ts: ts(5), id: "r", token: "t2", takeover: true },
      { type: "finish", ts: ts(5), id: "r", claim: "t2", status: "succeeded", summary: "looks good" },
    ] as never[];
    const by = Object.fromEntries(buildMapData(events, undefined, t0 + 10_000)!.nodes.map((n) => [n.id, n]));
    expect(by.a!.status).toBe("running");
    expect(by.a!.summary).toBeUndefined();
    expect(by.a!.result).toBeUndefined();
    expect(by.r!.summary).toBe("looks good");
    expect(by.r!.segments).toEqual([
      { kind: "wait", start: 1, end: 5, status: "waiting" },
      { kind: "work", start: 5, end: 5, status: "succeeded", summary: "looks good" },
    ]);
  });

  it("stays fast on a large graph (only the nodes an event touches are compared)", () => {
    const N = 7000;
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (ms: number) => new Date(t0 + ms).toISOString();
    const nodes = Object.fromEntries(Array.from({ length: N }, (_, i) => [`n${i}`, { run: "echo" }]));
    const events: unknown[] = [{ type: "plan", ts: ts(0), graph: { version: 1, nodes } }];
    for (let i = 0; i < N; i++) {
      events.push({ type: "start", ts: ts(i * 2 + 1), id: `n${i}`, key: "k" });
      events.push({ type: "finish", ts: ts(i * 2 + 2), id: `n${i}`, key: "k", status: "succeeded", summary: "ok" });
    }
    const started = performance.now();
    const data = buildMapData(events as never[])!;
    // 전체 비교였을 때는 이 크기에서 10초를 넘었다 (패널 조회 제한 10초)
    expect(performance.now() - started).toBeLessThan(2000);
    expect(data.nodes.every((n) => n.segments.length === 1 && n.segments[0]!.status === "succeeded")).toBe(true);
  });

  it("says who handles each agent node, the same way msh next routes it", () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { cheap: "claude -p --model haiku" },
        nodes: {
          mine: { agent: "for the lead" },
          qa: { agent: "check it", role: "qa" },
          be: { agent: "api", team: "users", role: "backend" },
          bg: { agent: "sort", runner: "cheap" },
          r: { run: "echo" },
        },
      },
    });
    const byId = Object.fromEntries(buildMapData(store.events(), store.graph)!.nodes.map((n) => [n.id, n]));
    expect(byId.mine).toMatchObject({ route: { kind: "lead" }, owner: "lead agent" });
    expect(byId.qa).toMatchObject({ route: { kind: "role", role: "qa" }, owner: "role qa" });
    expect(byId.be).toMatchObject({ route: { kind: "team" }, owner: "team users/backend" });
    expect(byId.bg).toMatchObject({ route: { kind: "headless", runner: "cheap" }, owner: "cheap", model: "haiku" });
    expect(byId.r!.route).toBeUndefined();
  });

  it("returns null without a plan", () => {
    expect(buildMapData(store.events())).toBeNull();
  });
});

it("keeps rejected starts off the map and splits work when the owner changes", () => {
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "pwd" }, b: { agent: "review" } } } });
  store.append({ type: "start", id: "a", key: "current", rev: 1 });
  store.append({ type: "start", id: "a", key: "stale", rev: 0 });
  store.append({ type: "ready", id: "b", key: "review" });
  store.append({ type: "claim", id: "b", token: "old", by: "alice" });
  store.append({ type: "claim", id: "b", token: "new", by: "bob", takeover: true });
  const nodes = buildMapData(store.events())!.nodes;
  expect(nodes.find(n => n.id === "a")!.segments).toHaveLength(1);
  expect(nodes.find(n => n.id === "b")!.segments.filter(s => s.kind === "work").map(s => [s.by, s.status]))
    .toEqual([["alice", "stopped"], ["bob", "running"]]);
});

it("shows only the latest plan while preserving revisions from earlier plans", () => {
  store.append({ type: "plan", graph: { version: 1, nodes: { old: { run: "pwd" } } } });
  store.append({ type: "reset" });
  patchGraph(store, [{ op: "add", id: "extra", node: { run: "pwd" } }]);
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "pwd" }, b: { agent: "review" }, c: { run: "date" } } } });
  store.append({ type: "reset" });
  store.append({ type: "start", id: "a", key: "a", rev: 5 });
  store.append({ type: "ready", id: "b", key: "b", rev: 5 });
  store.append({ type: "finish", id: "c", key: "c", rev: 5, status: "cached", summary: "cached" });
  const map = buildMapData(store.events())!;
  expect(Object.fromEntries(map.nodes.map(n => [n.id, n.status]))).toEqual({ a: "running", b: "ready", c: "cached" });
  expect(map.nodes.every(n => n.segments.length === 1)).toBe(true);
});

describe("phase", () => {
  it("attaches the phase every view reads, derived from status and route in one place", () => {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ts = (s: number) => new Date(t0 + s * 1000).toISOString();
    const graph = {
      version: 1,
      teams: { t: {} },
      nodes: {
        ok: { run: "true" },
        skip: { run: "true" },
        bad: { run: "false" },
        blk: { run: "true", needs: ["bad"] },
        work: { run: "sleep 9" },
        held: { agent: "hold", team: "t" },
        q: { agent: "headless", runner: "codex" },
        lead: { agent: "lead" },
        mem: { agent: "team", team: "t" },
        role: { agent: "role", role: "qa" },
        wait: { run: "true", needs: ["lead"] },
        gone: { run: "true" },
      },
    };
    const { gone: _gone, ...rest } = graph.nodes;
    const events = [
      { type: "plan", ts: ts(0), graph },
      { type: "patch", ts: ts(1), graph: { ...graph, nodes: rest }, ops: [{ op: "remove", id: "gone" }], reset: [] },
      { type: "start", ts: ts(2), id: "ok", key: "k" },
      { type: "finish", ts: ts(3), id: "ok", key: "k", status: "succeeded", summary: "ok" },
      { type: "finish", ts: ts(3), id: "skip", status: "skipped", summary: "skipped" },
      { type: "start", ts: ts(2), id: "bad", key: "k" },
      { type: "finish", ts: ts(3), id: "bad", key: "k", status: "failed", summary: "no" },
      { type: "start", ts: ts(4), id: "work", key: "k" },
      { type: "ready", ts: ts(4), id: "held", key: "k" },
      { type: "claim", ts: ts(5), id: "held", token: "t", by: "m1" },
      { type: "ready", ts: ts(4), id: "q", key: "k" },
      { type: "ready", ts: ts(4), id: "lead", key: "k" },
      { type: "ready", ts: ts(4), id: "mem", key: "k" },
      { type: "ready", ts: ts(4), id: "role", key: "k" },
    ] as never[];
    const data = buildMapData(events, undefined, t0 + 10_000)!;
    const phases = Object.fromEntries(data.nodes.map((n) => [n.id, n.phase]));
    expect(phases).toEqual({
      ok: "done",
      skip: "done",
      bad: "failed",
      blk: "blocked",
      work: "working",
      held: "working",
      q: "queued",
      lead: "lead",
      mem: "member",
      role: "member",
      wait: "pending",
      gone: "removed",
    } satisfies Record<string, NodePhase>);
    for (const n of data.nodes) expect(n.phase).toBe(phaseOf(n));
    expect(data.pace).toBe("fast");
  });

  it("derives the pace from the phases, and a pending reshape keeps it fast", () => {
    const node = (status: string, kind: "run" | "agent", route?: { kind: "lead" } | { kind: "headless"; runner: string } | { kind: "role"; role: string }) => {
      const n = { status, kind, ...(route ? { route } : {}) };
      return { ...n, phase: phaseOf(n) };
    };
    expect(paceOf([node("running", "run"), node("pending", "run")])).toBe("fast");
    expect(paceOf([node("ready", "agent", { kind: "headless", runner: "codex" })])).toBe("fast");
    expect(paceOf([node("ready", "agent", { kind: "lead" }), node("succeeded", "run")])).toBe("slow");
    expect(paceOf([node("ready", "agent", { kind: "role", role: "qa" })])).toBe("slow");
    expect(paceOf([node("pending", "run"), node("failed", "run")])).toBe("slow");
    expect(paceOf([node("skipped", "run"), node("failed", "run"), node("blocked", "run"), node("removed", "run")])).toBe("stop");
    expect(paceOf([node("succeeded", "run")], true)).toBe("fast");
    // phase가 있으면 그것을 따른다 (Core가 붙인 값이 기준이다).
    expect(paceOf([{ status: "pending", kind: "run", phase: "done" }])).toBe("stop");
    // phase가 없는 예전 데이터는 status와 route에서 계산한다.
    expect(paceOf([{ status: "ready", kind: "agent", route: { kind: "lead" } }])).toBe("slow");
  });
});
