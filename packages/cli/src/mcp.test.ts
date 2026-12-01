import { describe, expect, it } from "vitest";

import { mapView, mcpHandler } from "./mcp.js";

describe("mshr_map", () => {
  it("gives the view the map data in _meta, not the model", async () => {
    const map = { source: "mshr.yaml", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [{ id: "a", title: "A", status: "running" }], patches: [] };
    const handle = mcpHandler({
      version: "0.0.0",
      run: async (argv) => {
        if (argv[0] === "map") return { code: 0, stdout: JSON.stringify(map), stderr: "" };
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

  it("lets commands that wait on their own finish", async () => {
    calls.length = 0;
    await call({ args: ["run", "--foreground"] });
    await call({ args: ["work", "--as", "m1"] });
    await call({ args: ["ask", "q", "--wait"] });
    await call({ args: ["status"] });
    expect(calls.map((c) => c.timeoutMs)).toEqual([0, 180_000, 660_000, 60_000]);
  });
});
