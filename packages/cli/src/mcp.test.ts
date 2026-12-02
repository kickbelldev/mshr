import { describe, expect, it } from "vitest";

import { mapView, mcpHandler } from "./mcp.js";

describe("mshr_map", () => {
  it("gives the view the map data in _meta, not the model", async () => {
    const map = { source: "mshr.yaml", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [{ id: "a", title: "A", status: "running" }], pace: "fast", patches: [] };
    const handle = mcpHandler({
      version: "0.0.0",
      run: async (argv) => {
        if (argv.includes("map")) return { code: 0, stdout: JSON.stringify(map), stderr: "" };
        if (argv.includes("--json")) return { code: 0, stdout: JSON.stringify({ nodes: { a: { status: "running" } } }), stderr: "" };
        return { code: 0, stdout: "1 node: 1 running", stderr: "" };
      },
    });
    const res = (await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map", arguments: { cwd: "/p" } } })) as any;
    expect(res.result._meta["mshr/map"]).toEqual(map);
    expect(res.result.structuredContent).toMatchObject({ cwd: "/p", picked: true, live: true });
    expect(JSON.stringify(res.result.content)).not.toContain("startedAt");
  });

  it("embeds the shared map UI in the view", () => {
    const html = mapView("1.2.3");
    expect(html).toContain("mshrMap.connect");
    expect(html).not.toMatch(/<\/script(?![>])/i);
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
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { recordProject } = await import("./recent.js");
    const proj = mkdtempSync(join(tmpdir(), "mshr-mcp-"));
    const { writeFileSync } = await import("node:fs");
    mkdirSync(join(proj, ".mshr", "graphs", "build"), { recursive: true });
    writeFileSync(join(proj, ".mshr", "graphs", "build", "events.jsonl"), "");
    recordProject(proj, Date.now(), "build");
    const seen: string[][] = [];
    const h = mcpHandler({ version: "0", run: async (argv) => (seen.push(argv), ok) });
    const map = async (args: Record<string, unknown>) =>
      ((await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map", arguments: args } })) as any).result.structuredContent;
    expect((await map({ cwd: proj })).graph).toBe("build");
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
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { recordProject } = await import("./recent.js");
    const proj = mkdtempSync(join(tmpdir(), "mshr-mcp-"));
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

describe("mshr_map when only the map fails", () => {
  it("tells the view why and asks it to read again", async () => {
    const h = mcpHandler({
      version: "0",
      run: async (argv) =>
        argv.includes("map") ? { code: 1, stdout: "x".repeat(1_000_000), stderr: "stdout maxBuffer length exceeded" } : { code: 0, stdout: "1 node", stderr: "" },
    });
    const res = (await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mshr_map", arguments: { cwd: "/p", graph: "" } } })) as any;
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent).toMatchObject({ cwd: "/p", open: true, live: false });
    expect(res.result.structuredContent.error).toContain("maxBuffer");
    // 잘린 지도 출력은 응답에 싣지 않는다
    expect(JSON.stringify(res).length).toBeLessThan(10_000);
  });
});
