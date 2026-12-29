import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInProcessMapReader, mcpHandler, TOOLS } from "./mcp.js";
import { recordProject } from "./recent.js";
import { createRunsReader } from "./runs.js";
import { tempDir } from "./testdir.js";

const at = (minute: number) => new Date(Date.parse("2026-12-01T00:00:00Z") + minute * 60_000).toISOString();
const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const line = (minute: number, event: object) => JSON.stringify({ ...event, ts: at(minute) }) + "\n";
const plan = (minute: number, n: number, title: string) => line(minute, { type: "plan", planId: id(n), graph: { version: 1, title, nodes: { a: { run: "true" } } } });
const ran = (minute: number, status = "succeeded") => line(minute, { type: "start", id: "a", key: "k" }) + line(minute, { type: "finish", id: "a", key: "k", status, outputHash: "h", summary: "ok" });

describe("runs across projects", () => {
  let shop: string;
  let site: string;
  const write = (root: string, graph: string, text: string) => {
    const dir = join(root, ".mshr", ...(graph ? ["graphs", graph] : []));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "events.jsonl"), text);
  };
  beforeEach(() => {
    vi.stubEnv("MSHR_STATE_DIR", tempDir("mshr-state-"));
    [shop, site] = [tempDir("mshr-shop-"), tempDir("mshr-site-")];
    write(shop, "", plan(0, 1, "First") + ran(1) + plan(5, 2, "Second") + ran(6, "failed"));
    write(shop, "copy", plan(2, 3, "Copy") + ran(3));
    write(site, "", plan(8, 4, "Site"));
    for (const root of [shop, site]) recordProject(root);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("collects every graph of recent projects, the latest change first", () => {
    const read = createRunsReader();
    const seen = () => read().map((r) => [r.title, r.graph, r.state, !!r.past]);
    expect(seen()).toEqual([["Site", "", "waiting", false], ["Second", "", "failed", false], ["Copy", "copy", "done", false], ["First", "", "done", true]]);
    appendFileSync(join(shop, ".mshr", "graphs", "copy", "events.jsonl"), plan(9, 5, "Copy again") + ran(10));
    expect(seen().slice(0, 2)).toEqual([["Copy again", "copy", "done", false], ["Site", "", "waiting", false]]);
    rmSync(join(site, ".mshr"), { recursive: true });
    expect(seen()).not.toContainEqual(["Site", "", "waiting", false]);
  });

  it("lists runs and opens an earlier one for the screen only", async () => {
    const handle = mcpHandler({ version: "0", run: async () => ({ code: 1, stdout: "", stderr: "" }), readMap: createInProcessMapReader(), readRuns: createRunsReader() });
    const call = async (name: string, args: object) => ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as any).result.structuredContent;
    const { runs } = await call("mshr_map_runs", {});
    const first = runs.find((r: any) => r.title === "First");
    const past = await call("mshr_map_data", { cwd: first.cwd, graph: "", plan: first.planId });
    expect(past).toMatchObject({ live: false, open: false, map: { title: "First", past: true }, nextQuery: { graph: "", plan: id(1) } });
    // 지금 계획이거나 없어진 계획이면 붙들지 않고 지금 계획을 따라간다.
    for (const plan of [id(2), id(9)]) {
      const now = await call("mshr_map_data", { cwd: first.cwd, graph: "", plan });
      expect(now.map.title).toBe("Second");
      expect(now.nextQuery).not.toHaveProperty("plan");
    }
    expect(TOOLS.find((t) => t.name === "mshr_map_runs")!._meta).toMatchObject({ ui: { visibility: ["app"] }, "openai/visibility": "private" });
  });
});
