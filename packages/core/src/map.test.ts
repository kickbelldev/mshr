import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { buildMapData } from "./map.js";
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
  it("turns the event log into per-node segments, edits and final status", async () => {
    store.append({
      type: "plan",
      graph: { version: 1, nodes: { a: { run: "echo a", inputs: [] }, review: { agent: "look", needs: ["a"] }, gone: { run: "exit 1" } } },
      source: "mshr.yaml",
    });
    await runWorker(store);
    claimNext(store);
    completeAgent(store, "review", { summary: "fine" });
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
