import { buildMapData, claimForClient, deriveState, runWorker, sendMessage, Store } from "@mshr/core";
import { MAP_DATA_TOOL, MAP_REPLY_TOOL } from "@mshr/ui";
import { mkdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { chromium } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReplier } from "./map-reply.js";
import { mcpHandler, TOOLS } from "./mcp.js";
import { type ServedMap, serveMap } from "./serve.js";
import { tempDir } from "./testdir.js";

let root: string;
let store: Store;
let served: ServedMap;
let started: string[];
let question: string;
const reply = () => createReplier((s, plan) => started.push(`${s.graph ?? "main"} ${plan === planId()}`));
const planId = () => deriveState(store.events()).planId!;
const answers = () => buildMapData(store.events())!.messages!.map((m) => m.answer?.text);

beforeEach(async () => {
  root = tempDir("mshr-serve-");
  Store.init(root);
  store = new Store(root, "build");
  mkdirSync(store.dir, { recursive: true });
  started = [];
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" } } } });
  await runWorker(store);
  const [task] = claimForClient(store, "codex");
  question = sendMessage(store, "user", "v1 or v2?", { token: task!.claim, question: true, options: ["v1", "v2"] }).id;
  served = await serveMap(store, "0", reply());
});
afterEach(async () => {
  await served.close();
  rmSync(root, { recursive: true, force: true });
});

/** fetch는 Host와 Origin을 바꾸지 못한다. */
function post(body: object, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  const url = new URL(served.url);
  return new Promise((done, failed) => {
    const req = request({ host: "127.0.0.1", port: url.port, path: "/call", method: "POST", headers: { origin: url.origin, authorization: `Bearer ${url.hash.slice(1)}`, ...headers } }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d)).on("end", () => done({ status: res.statusCode!, body: text }));
    });
    req.on("error", failed).end(JSON.stringify(body));
  });
}
const answer = (extra: object = {}) => ({ name: MAP_REPLY_TOOL, arguments: { plan: planId(), reply: { kind: "answer", message: question, text: "v2" }, ...extra } });

describe("msh map --serve", () => {
  it("reads and answers only the graph it was opened for", async () => {
    const data = JSON.parse((await post({ name: MAP_DATA_TOOL, arguments: { cwd: "/elsewhere", graph: "other" } })).body);
    expect(data.structuredContent).toMatchObject({ cwd: root, graph: "build", map: { graph: "build" } });
    expect(data.structuredContent.projects).toBeUndefined();
    expect(JSON.parse((await post(answer({ cwd: "/elsewhere", graph: "" }))).body).structuredContent).toEqual({ reply: "recorded" });
    expect(answers()).toEqual(["v2"]);
    expect(started).toEqual(["build true"]);
    expect(JSON.parse((await post(answer())).body).structuredContent).toEqual({ reply: "changed" });
  });

  it("refuses requests without the key, from other pages and through other host names", async () => {
    expect((await post(answer(), { authorization: "Bearer nope" })).status).toBe(401);
    expect((await post(answer(), { authorization: "" })).status).toBe(401);
    expect((await post(answer(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(answer(), { host: "evil.example", origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ name: "msh", arguments: { args: ["run"] } })).status).toBe(404);
    expect(answers()).toEqual([undefined]);
    const page = await fetch(served.url);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await page.text()).not.toContain(new URL(served.url).hash.slice(1));
  });

  it("answers from a real browser page", async () => {
    const browser = await chromium.launch().catch((error) => {
      if (process.env.CI) throw error;
      return chromium.launch({ channel: "chrome" });
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      await page.goto(served.url);
      await page.getByRole("button", { name: "v2", exact: true }).click();
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.locator(".mm-reply-note").getByText(/^Recorded/).waitFor();
      await page.locator(".mm-for-you").waitFor({ state: "detached" });
      expect(await page.locator(".mm-crew .mm-answer").innerText()).toBe("v2");
      expect(answers()).toEqual(["v2"]);
    } finally {
      await browser.close();
    }
  }, 60_000);
});

describe("the reply tool of msh mcp", () => {
  const call = async (args: object) => {
    const handle = mcpHandler({ version: "0", run: async () => ({ code: 1, stdout: "", stderr: "" }), reply: reply() });
    return ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: MAP_REPLY_TOOL, arguments: args } })) as any).result;
  };

  it("is hidden from the model", () => {
    expect(TOOLS.find((t) => t.name === MAP_REPLY_TOOL)!._meta).toMatchObject({ ui: { visibility: ["app"] }, "openai/visibility": "private" });
  });

  it("does not guess the project and does not touch another graph", async () => {
    const { arguments: args } = answer();
    expect((await call(args)).structuredContent).toEqual({ reply: "failed" });
    expect((await call({ ...args, cwd: root, graph: "" })).structuredContent).toEqual({ reply: "changed" });
    expect(answers()).toEqual([undefined]);
    expect((await call({ ...args, cwd: root, graph: "build" })).structuredContent).toEqual({ reply: "recorded" });
  });
});
