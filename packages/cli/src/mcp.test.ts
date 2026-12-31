import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "@mshr/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordProject, stateHome } from "./recent.js";
import { tempDir } from "./testdir.js";

import { MAP_DATA_TOOL, MAP_VIEW_URI as MAP_URI } from "@mshr/ui";

import { createInProcessMapReader, mcpHandler, TOOLS } from "./mcp.js";

describe("mshr_map", () => {
  const map = { source: "mshr.yaml", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [{ id: "a", title: "A", status: "running" }], pace: "fast", patches: [] };
  const handle = mcpHandler({
    version: "0.0.0",
    run: async (argv) => (argv.includes("map") ? { code: 0, stdout: JSON.stringify(map), stderr: "" } : { code: 0, stdout: "1 node: 1 running", stderr: "" }),
  });
  const call = async (name: string) => ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { cwd: "/p" } } })) as any).result;

  it("gives the agent the status and the screen what to look at, without the map data", async () => {
    const res = await call("mshr_map");
    expect(res.content[0].text).toBe("1 node: 1 running");
    expect(res.structuredContent).toMatchObject({ cwd: "/p", picked: true, graph: "" });
    expect(JSON.stringify(res)).not.toContain("startedAt");
  });

  // ChatGPT·Codex는 화면에 넘기는 결과에서 _meta를 버린다: 지도 데이터는 화면이 부르는 도구의 structuredContent로만 간다.
  it("hands the map data to the screen in structuredContent of an app-only tool", async () => {
    const res = await call("mshr_map_data");
    expect(res.structuredContent).toMatchObject({ cwd: "/p", picked: true, live: true, open: true, map });
    expect(res._meta).toBeUndefined();
    const tool = TOOLS.find((t) => t.name === "mshr_map_data")!;
    expect(tool._meta).toMatchObject({ ui: { visibility: ["app"] }, "openai/visibility": "private" });
  });

  it("names the screen by its code so hosts that cache screens by address load a new one", async () => {
    expect(MAP_URI).toMatch(/^ui:\/\/mshr\/map-[0-9a-f]{12}\.html$/);
    const handle = mcpHandler({ version: "0", run: async () => ({ code: 0, stdout: "", stderr: "" }) });
    const tools = ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as any).result.tools;
    expect(tools.find((t: any) => t.name === "mshr_map")._meta).toMatchObject({ ui: { resourceUri: MAP_URI }, "openai/outputTemplate": MAP_URI });
    // Antigravity 앱은 대화 옆 패널과 전체 화면에 같은 지도를 띄운다.
    expect(tools.find((t: any) => t.name === "mshr_map")._meta["com.google.antigravity/ui"].entrypoints.map((e: any) => e.type)).toEqual(["aux_pane", "global"]);
    // 799d414d0585: 이전 버전(main ef41b00)의 화면 주소. 예전 대화가 저장해 둔 주소로 다시 읽어도 지금 화면이 열린다.
    for (const uri of [MAP_URI, "ui://mshr/map-799d414d0585.html", "ui://mshr/map.html"]) {
      const res = (await handle({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri } })) as any;
      expect(res.result.contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app" });
      // 누르지 않아도 옆 패널에 열린다: 앞은 Claude, 뒤는 ChatGPT·Codex가 읽는다.
      expect(res.result.contents[0]._meta).toMatchObject({
        ui: { preferredDisplayMode: "fullscreen" },
        "openai/ui": { availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "fullscreen" },
      });
    }
    const other = (await handle({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://mshr/other.html" } })) as any;
    expect(other.error.code).toBe(-32002);
  });
});

describe("msh tool", () => {
  const calls: { argv: string[]; cwd: string; timeoutMs: number }[] = [];
  const handle = mcpHandler({
    version: "0.0.0",
    run: async (argv, cwd, timeoutMs) => (calls.push({ argv, cwd, timeoutMs }), { code: 0, stdout: "", stderr: "" }),
  });
  const call = (args: Record<string, unknown>) => handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "msh", arguments: args } });

  it("names the project with -C when the call gives one, so inherited MSHR_ROOT/MSHR_GRAPH can't override it", async () => {
    calls.length = 0;
    await call({ args: ["done", "x"], cwd: "/b" });
    await call({ args: ["done", "x"] });
    expect(calls.map((c) => c.argv)).toEqual([["-C", "/b", "done", "x"], ["done", "x"]]);
  });

  it("runs in the server's directory, never in the most recent project", async () => {
    calls.length = 0;
    await call({ args: ["done", "review"] });
    expect(calls[0]!.cwd).toBe(process.cwd());
  });

  it("waits as long as wait asks for, even after -g", async () => {
    calls.length = 0;
    await call({ args: ["-g", "build", "wait", "--timeout", "300"], cwd: "/p" });
    expect(calls[0]).toMatchObject({ cwd: "/p", timeoutMs: 360_000 });
    await call({ args: ["wait", "--timeout=300"] });
    expect(calls[1]!.timeoutMs).toBe(360_000);
  });

  it("passes input to the command's standard input", async () => {
    calls.length = 0;
    const inputs: (string | undefined)[] = [];
    const h = mcpHandler({ version: "0", run: async (_a, _c, _t, input) => (inputs.push(input), { code: 0, stdout: "", stderr: "" }) });
    await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "msh", arguments: { args: ["plan", "-"], input: "version: 1" } } });
    expect(inputs).toEqual(["version: 1"]);
  });

  it("lets commands that wait on their own finish", async () => {
    calls.length = 0;
    await call({ args: ["run", "--foreground"] });
    await call({ args: ["work", "--as", "m1"] });
    await call({ args: ["ask", "q", "--wait"] });
    await call({ args: ["status"] });
    expect(calls.map((c) => c.timeoutMs)).toEqual([0, 180_000, 660_000, 60_000]);
  });
});

describe("mshr_map graph choice", () => {
  const ok = { code: 0, stdout: "{\"nodes\":{}}", stderr: "" };
  it("opens the graph last used in a project, but keeps the default graph once the view asks for it", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { recordProject } = await import("./recent.js");
    const proj = tempDir("mshr-mcp-");
    mkdirSync(join(proj, ".mshr", "graphs", "build"), { recursive: true });
    mkdirSync(join(proj, "src"));
    writeFileSync(join(proj, ".mshr", "graphs", "build", "events.jsonl"), "");
    recordProject(proj, Date.now(), "build");
    const seen: string[][] = [];
    const h = mcpHandler({ version: "0", run: async (argv) => (seen.push(argv), ok) });
    const map = async (args: Record<string, unknown>) =>
      ((await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map", arguments: args } })) as any).result.structuredContent;
    expect(await map({ cwd: proj })).toMatchObject({ graph: "build", nextQuery: { cwd: proj, graph: "build" } });
    expect(seen.at(-1)!.slice(0, 4)).toEqual(["-C", proj, "-g", "build"]);
    expect((await map({ cwd: proj, graph: "" })).graph).toBe("");
    expect(seen.at(-1)!).not.toContain("-g");
    // 프로젝트 안의 하위 폴더에서도 그 프로젝트의 기록을 쓴다
    expect((await map({ cwd: join(proj, "src") })).graph).toBe("build");
    // 링크로 열어도 같은 프로젝트다 (물리 경로로 비교)
    const { symlinkSync } = await import("node:fs");
    symlinkSync(proj, `${proj}-link`);
    expect((await map({ cwd: `${proj}-link` })).graph).toBe("build");
    // 하위 폴더가 따로 프로젝트면 그 프로젝트가 먼저다: 상위 프로젝트의 그래프를 가져오지 않는다
    mkdirSync(join(proj, "child", ".mshr"), { recursive: true });
    expect((await map({ cwd: join(proj, "child") })).graph).toBe("");
  });

  it("falls back to the default graph when the recorded one is gone", async () => {
    const { mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { recordProject } = await import("./recent.js");
    const proj = tempDir("mshr-mcp-");
    mkdirSync(join(proj, ".mshr"));
    recordProject(proj, Date.now(), "gone");
    const h = mcpHandler({
      version: "0",
      run: async (argv) => (argv.includes("gone") ? { code: 2, stdout: "", stderr: 'named graph "gone" not found' } : { code: 0, stdout: '{"nodes":[]}', stderr: "" }),
    });
    const res = (await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map", arguments: { cwd: proj } } })) as any;
    expect(res.result.structuredContent).toMatchObject({ graph: "" });
    expect(res.result.isError).toBeUndefined();
  });
});

describe("mshr_map_data when the map fails", () => {
  it("tells the view why and asks it to read again", async () => {
    const h = mcpHandler({
      version: "0",
      run: async () => ({ code: 1, stdout: "x".repeat(1_000_000), stderr: "stdout maxBuffer length exceeded" }),
    });
    const res = (await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map_data", arguments: { cwd: "/p", graph: "" } } })) as any;
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent).toMatchObject({ cwd: "/p", open: true, live: false });
    expect(res.result.structuredContent.error).toContain("maxBuffer");
    // 잘린 지도 출력은 응답에 싣지 않는다
    expect(JSON.stringify(res).length).toBeLessThan(10_000);
  });
});

describe("no graph to show", () => {
  const call = async (run: Parameters<typeof mcpHandler>[0]["run"], name: string, args: Record<string, unknown>) =>
    ((await mcpHandler({ version: "0", run })({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as any).result;

  it("keeps the selected project and graph together on a transient read failure", async () => {
    const run = async () => ({ code: 1, stdout: "", stderr: "timed out" });
    for (const name of ["mshr_map", MAP_DATA_TOOL]) {
      const response = await call(run, name, {});
      const { cwd, graph, nextQuery } = response.structuredContent;
      expect(response.isError).toBe(true);
      expect(nextQuery).toEqual({ cwd, graph });
    }
  });

  it("is decided by the usage exit code the same way for both tools, and the screen keeps reading", async () => {
    const run = async () => ({ code: 2, stdout: "", stderr: "msh: no default graph in /p; named graphs: build" });
    for (const name of ["mshr_map", "mshr_map_data"]) {
      const res = await call(run, name, { cwd: "/p", graph: "" });
      expect(res.isError).toBeUndefined();
      expect(res.structuredContent).toMatchObject({ cwd: "/p", graph: "", open: true });
      const auto = await call(run, name, { cwd: "/p" });
      expect(auto.structuredContent).toMatchObject({ graph: null, nextQuery: { cwd: "/p" } });
      expect(auto.structuredContent.nextQuery).not.toHaveProperty("graph");
      expect(res.structuredContent.nextQuery).toEqual({ cwd: "/p", graph: "" });
      expect(res.structuredContent.error).toContain("No msh graph in /p yet. no default graph");
      expect(res.structuredContent.absent).toBe(true);
    }
  });

  it("does not leave the recorded graph when reading it only failed for a while", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { recordProject } = await import("./recent.js");
    const proj = tempDir("mshr-mcp-");
    mkdirSync(join(proj, ".mshr", "graphs", "build"), { recursive: true });
    writeFileSync(join(proj, ".mshr", "graphs", "build", "events.jsonl"), "");
    recordProject(proj, Date.now(), "build");
    const seen: string[][] = [];
    const run = async (argv: string[]) => (seen.push(argv), { code: 1, stdout: "", stderr: "stdout maxBuffer length exceeded" });
    const res = await call(run, "mshr_map_data", { cwd: proj });
    expect(res.structuredContent).toMatchObject({ graph: "build", open: true });
    expect(res.isError).toBe(true);
    expect(seen).toHaveLength(1);
  });
});

describe("in-process map reads", () => {
  let cwd: string;
  let store: Store;
  const run = vi.fn(async (): Promise<never> => { throw new Error("unexpected subprocess"); });
  let handle: ReturnType<typeof mcpHandler>;
  const call = async (name: string, args: Record<string, unknown> = { cwd }) =>
    ((await handle({ id: 1, method: "tools/call", params: { name, arguments: args } })) as any).result;

  beforeEach(() => {
    cwd = tempDir("mshr-map-read-");
    vi.stubEnv("MSHR_STATE_DIR", join(cwd, "state"));
    vi.stubEnv("MSHR_GRAPH", undefined);
    store = Store.init(cwd);
    handle = mcpHandler({ version: "0", run, readMap: createInProcessMapReader() });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("reads appends from the selected project without inheriting the server graph or changing the recent projects", async () => {
    store.append({ type: "plan", graph: { version: 1, budget: { agentRuns: 0 }, nodes: { step: { run: "echo ok" } } } });
    recordProject(cwd, 42);
    const recent = join(stateHome(), "projects.json");
    const before = readFileSync(recent, "utf8");
    const originalCwd = process.cwd();
    vi.stubEnv("MSHR_ROOT", join(cwd, "other"));
    vi.stubEnv("MSHR_GRAPH", "unrelated");
    expect((await call("mshr_map")).content[0].text).toContain("raise it with msh budget");
    const first = await call(MAP_DATA_TOOL, { cwd, graph: "main" });
    expect(first.structuredContent.map.nodes).toMatchObject([{ id: "step", status: "pending" }]);
    store.append({ type: "start", id: "step", key: "k" });
    expect((await call(MAP_DATA_TOOL)).structuredContent.map.nodes).toMatchObject([{ id: "step", status: "running" }]);
    expect((await call("mshr_map")).structuredContent.status).toContain("1 running");
    expect(process.cwd()).toBe(originalCwd);
    expect(process.env.MSHR_ROOT).toBe(join(cwd, "other"));
    expect(process.env.MSHR_GRAPH).toBe("unrelated");
    expect(readFileSync(recent, "utf8")).toBe(before);
  });

  it("distinguishes an empty journal, a missing project, and an invalid working directory", async () => {
    expect((await call("mshr_map")).structuredContent.status).toBe("no graph");
    const empty = await call(MAP_DATA_TOOL);
    expect(empty.structuredContent.error).toContain("no graph: msh plan first");
    expect(empty.isError).toBeUndefined();
    rmSync(store.dir, { recursive: true });
    for (const name of ["mshr_map", MAP_DATA_TOOL]) {
      const absent = await call(name);
      expect(absent.isError).toBeUndefined();
      expect(absent.structuredContent.error).toContain("no .mshr/ found");
      const missing = await call(name, { cwd: join(cwd, "missing") });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent.error).toContain("ENOENT");
    }
    const file = join(cwd, "file");
    writeFileSync(file, "");
    expect((await call(MAP_DATA_TOOL, { cwd: file })).structuredContent.error).toContain("not a directory");
  });

  it("keeps a recorded named graph on read errors and follows the default when the named graph disappears", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { main: { run: "true" } } } });
    const named = new Store(cwd, "build");
    mkdirSync(named.dir, { recursive: true });
    named.append({ type: "plan", graph: { version: 1, nodes: { build: { run: "true" } } } });
    recordProject(cwd, 42, "build");
    expect((await call(MAP_DATA_TOOL)).structuredContent.map.nodes).toMatchObject([{ id: "build" }]);
    // A present journal with unreadable graph data is a runtime error.
    named.append({ type: "plan", graph: { version: 1, nodes: null as never } });
    const error = await call(MAP_DATA_TOOL);
    expect(error.isError).toBe(true);
    expect(error.structuredContent.nextQuery).toEqual({ cwd, graph: "build" });
    rmSync(named.dir, { recursive: true });
    expect((await call(MAP_DATA_TOOL)).structuredContent).toMatchObject({ graph: "", map: { nodes: [{ id: "main" }] } });
    const explicit = await call(MAP_DATA_TOOL, { cwd, graph: "build" });
    expect(explicit.structuredContent.error).toContain('named graph "build" not found');
    expect(explicit.structuredContent.nextQuery).toEqual({ cwd, graph: "build" });
  });

  it("evicts an absent store cache entry so recreating .mshr returns fresh events", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { old: { run: "true" } } } });
    expect((await call(MAP_DATA_TOOL)).structuredContent.map.nodes).toMatchObject([{ id: "old" }]);
    rmSync(store.dir, { recursive: true });
    expect((await call(MAP_DATA_TOOL)).structuredContent.error).toContain("no .mshr/ found");
    const fresh = Store.init(cwd);
    fresh.append({ type: "plan", graph: { version: 1, nodes: { fresh1: { run: "true" }, fresh2: { run: "true" } } } });
    fresh.append({ type: "start", id: "fresh1", key: "k" });
    expect((await call(MAP_DATA_TOOL)).structuredContent.map.nodes).toMatchObject([
      { id: "fresh1", status: "running" },
      { id: "fresh2", status: "pending" },
    ]);
  });
});
