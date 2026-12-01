import { execFile } from "node:child_process";
import { createInterface } from "node:readline";

import { MARK_DARK, MARK_LIGHT } from "./mcp-icons.js";
import { recentProjects, recordProject } from "./recent.js";

/**
 * msh mcp: msh CLI를 감싼 얇은 로컬 MCP 서버 (stdio, 한 줄에 JSON-RPC 메시지 하나).
 *
 * 셸이 없는 데스크톱 앱(Claude 데스크톱의 채팅, ChatGPT 데스크톱)에서도 msh를 쓰게 하고,
 * 실행 지도(msh map)를 MCP Apps 화면으로 내려준다. Claude는 이 화면을 대화 안이나 사이드 패널에,
 * ChatGPT는 사이드바 앱으로 띄운다. 도구는 모두 msh 명령을 그대로 부른다 (상태·규칙은 CLI 한 곳에만).
 */

export const MAP_URI = "ui://mshr/map.html";
const UI_MIME = "text/html;profile=mcp-app";
const LIVE = new Set(["running", "claimed"]);

type Json = Record<string, unknown>;
type RunResult = { code: number; stdout: string; stderr: string };

const CWD_PROP = {
  type: "string",
  description: "Absolute path of the project directory that holds (or will hold) .mshr/. Defaults to the server's working directory.",
};
const GRAPH_PROP = { type: "string", description: "Named graph (msh -g <name>). Leave out for the default graph." };

const svg = (text: string) => `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
export const ICONS = [
  { src: svg(MARK_LIGHT), mimeType: "image/svg+xml", theme: "light" },
  { src: svg(MARK_DARK), mimeType: "image/svg+xml", theme: "dark" },
];

const mapMeta = {
  ui: { resourceUri: MAP_URI },
  // ChatGPT·Codex 앱: 왼쪽 사이드바에 앱으로 띄운다 (Plugin Extensions의 global 진입점).
  // 사이드바에서 열 때는 인자가 {}로 온다: 마지막으로 쓴 프로젝트를 보여 준다.
  "openai/ui": { entrypoints: [{ type: "global" }] },
  "ui/resourceUri": MAP_URI,
  "openai/outputTemplate": MAP_URI,
  "openai/widgetAccessible": true,
};

export const TOOLS = [
  {
    name: "msh",
    title: "Run an msh command",
    description:
      "Run the msh task graph CLI in a project directory and return its output. Pass the arguments after `msh`, for example " +
      '["plan","mshr.yaml"], ["run"], ["wait","--timeout","60"], ["next"], ["done","review","--summary","..."], ["status"]. ' +
      'Read the usage once with ["skill"]. Long-running commands (wait) block up to their timeout.',
    inputSchema: {
      type: "object",
      properties: {
        args: { type: "array", items: { type: "string" }, description: "Arguments after msh." },
        cwd: CWD_PROP,
      },
      required: ["args"],
    },
  },
  {
    name: "mshr_map",
    title: "Show the msh run map",
    description:
      "Show the task graph of a project as an interactive map (graph, timeline, node details) that keeps itself up to date while nodes run. " +
      "Returns the node statuses as text too.",
    inputSchema: { type: "object", properties: { cwd: { ...CWD_PROP, description: "Absolute path of the project directory that holds .mshr/. Defaults to the project used last." }, graph: GRAPH_PROP } },
    annotations: { title: "mshr map", readOnlyHint: true },
    icons: ICONS,
    _meta: mapMeta,
  },
];

export async function serveMcp(cli: string, version: string): Promise<void> {
  const run = (args: string[], cwd: string, timeoutMs: number) =>
    new Promise<RunResult>((done) => {
      execFile(process.execPath, [cli, ...args], { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        done({ code, stdout: String(stdout), stderr: String(stderr) || (err && typeof err.code !== "number" ? err.message : "") });
      });
    });

  const send = (msg: Json) => process.stdout.write(JSON.stringify(msg) + "\n");
  const handler = mcpHandler({ version, run });
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      continue;
    }
    // 요청마다 따로 처리한다: wait처럼 오래 걸리는 호출이 다른 호출을 막지 않게.
    void handler(msg).then((reply) => reply && send(reply));
  }
}

type Deps = {
  version: string;
  run: (args: string[], cwd: string, timeoutMs: number) => Promise<RunResult>;
};

/** 메시지 하나에 대한 응답 (알림이면 undefined). 테스트에서 run을 바꿔 끼운다. */
export function mcpHandler({ version, run }: Deps) {
  const graphArgs = (graph: unknown) => (typeof graph === "string" && graph !== "" ? ["-g", graph] : []);
  // 프로젝트를 안 주면(사이드바에서 인자 없이 열 때) 최근에 msh를 쓴 프로젝트를 본다.
  const given = (cwd: unknown): cwd is string => typeof cwd === "string" && cwd !== "";
  const dirOf = (cwd: unknown) => (given(cwd) ? cwd : (recentProjects()[0]?.path ?? process.cwd()));
  const projects = () => recentProjects().slice(0, 10).map((p) => p.path);
  const text = (r: RunResult) => [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || `(exit ${r.code})`;

  async function callTool(name: string, args: Json): Promise<Json> {
    const cwd = dirOf(args.cwd);
    if (name === "msh") {
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      if (argv[0] === "mcp") return { content: [{ type: "text", text: "msh mcp is this server" }], isError: true };
      // wait는 --timeout만큼 막힌다: 그보다 조금 넉넉하게 기다린다.
      const t = argv.indexOf("--timeout");
      const waitSec = argv[0] === "wait" ? Number(t >= 0 ? argv[t + 1] : 60) || 60 : 0;
      const r = await run(argv, cwd, (waitSec + 60) * 1000);
      return { content: [{ type: "text", text: text(r) }], ...(r.code !== 0 ? { isError: true } : {}) };
    }
    if (name === "mshr_map") {
      const g = graphArgs(args.graph);
      const [status, json, page] = await Promise.all([
        run([...g, "status"], cwd, 30_000),
        run([...g, "status", "--json"], cwd, 30_000),
        run([...g, "map", "--out", "-"], cwd, 30_000),
      ]);
      if (status.code !== 0) {
        // 그래프가 아직 없는 것은 오류가 아니다 (사이드바에서 처음 열었을 때 등).
        const noGraph = /no \.mshr\/ found|no graph/.test(text(status));
        const message = noGraph
          ? `No msh graph in ${cwd} yet. Ask the agent to plan and run one with msh; the map shows the most recent project here.`
          : text(status);
        return {
          content: [{ type: "text", text: message }],
          // picked: 프로젝트를 받았는지. 안 받았는데 그래프도 없으면 화면은 이 cwd에 묶이지 않고 다시 최근 프로젝트를 찾는다.
          structuredContent: { cwd, picked: given(args.cwd), graph: args.graph ?? null, live: false, error: message, projects: projects() },
          ...(noGraph ? {} : { isError: true }),
        };
      }
      let live = false;
      try {
        const nodes = (JSON.parse(json.stdout) as { nodes: Record<string, { status: string }> }).nodes;
        live = Object.values(nodes).some((n) => LIVE.has(n.status));
      } catch {
        // 상태를 못 읽으면 다시 읽지 않는다.
      }
      return {
        content: [{ type: "text", text: text(status) }],
        structuredContent: { cwd, picked: given(args.cwd), graph: args.graph ?? null, live, status: text(status), projects: projects() },
        // 지도 HTML은 화면만 쓴다: 모델 컨텍스트에 넣지 않게 _meta에 둔다.
        _meta: { "mshr/html": page.code === 0 ? page.stdout : "" },
      };
    }
    return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
  }

  return async function handle(msg: Json): Promise<Json | undefined> {
    const { id, method } = msg;
    const params = (msg.params ?? {}) as Json;
    if (id === undefined || id === null) return undefined; // 알림 (notifications/initialized 등)
    const ok = (result: Json) => ({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        return ok({
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "mshr", title: "mshr", version, icons: ICONS, websiteUrl: "https://github.com/kickbelldev/mshr" },
          instructions:
            "mshr runs multi-step work as a task graph. Call the msh tool with [\"skill\"] once to read how to plan and run a graph, " +
            "and mshr_map to show the user the run map.",
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "tools/call": {
        const name = String(params.name ?? "");
        return ok(await callTool(name, (params.arguments ?? {}) as Json));
      }
      case "resources/list":
        return ok({ resources: [{ uri: MAP_URI, name: "mshr map", mimeType: UI_MIME, description: "Live run map of an msh task graph" }] });
      case "resources/templates/list":
        return ok({ resourceTemplates: [] });
      case "resources/read":
        if (params.uri !== MAP_URI) return { jsonrpc: "2.0", id, error: { code: -32002, message: `unknown resource: ${String(params.uri)}` } };
        return ok({
          contents: [
            {
              uri: MAP_URI,
              mimeType: UI_MIME,
              text: mapView(version),
              _meta: { ui: { prefersBorder: false }, "openai/widgetPrefersBorder": false },
            },
          ],
        });
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${String(method)}` } };
    }
  };
}

/**
 * MCP Apps 화면. 호스트와 postMessage(JSON-RPC)로 말한다: ui/initialize → 도구 결과 알림을 받아
 * msh map의 HTML을 그대로 그리고, 실행 중인 노드가 있으면 3초마다 mshr_map을 다시 부른다.
 * Claude에서는 "사이드 패널" 버튼이 전체 화면(사이드 패널) 표시를 요청한다.
 */
export function mapView(version: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>mshr map</title>
<style>
body { margin: 0; font: 14px system-ui, sans-serif; }
#mshr-bar { position: fixed; top: 8px; right: 8px; z-index: 10; display: flex; gap: 6px; align-items: center; font: 12px system-ui, sans-serif; }
#mshr-bar select { font: inherit; padding: 2px 4px; border-radius: 6px; border: 1px solid var(--line, #ccd); background: var(--panel, #fff); color: var(--ink, #111); max-width: 160px; }
#mshr-bar button { font: inherit; padding: 3px 8px; border-radius: 6px; border: 1px solid var(--line, #ccd); background: var(--panel, #fff); color: var(--ink, #111); cursor: pointer; }
#mshr-bar span { color: var(--muted, #667); }
.mshr-empty { padding: 16px; color: #667; }
</style></head>
<body><p class="mshr-empty">Waiting for the graph…</p>
<script>
(() => {
  const VERSION = ${JSON.stringify(version)};
  let seq = 0, host = {}, args = {}, projects = [], timer;
  const pending = new Map();
  const post = (m) => window.parent.postMessage(m, "*");
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); post({ jsonrpc: "2.0", id, method, params });
  });
  const notify = (method, params) => post({ jsonrpc: "2.0", method, params });

  const applyTheme = () => {
    if (host.theme === "light" || host.theme === "dark") document.documentElement.dataset.theme = host.theme;
  };
  const resize = () => notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.scrollHeight) });

  function bar(live) {
    document.getElementById("mshr-bar")?.remove();
    const b = document.createElement("div"); b.id = "mshr-bar";
    if (live) { const s = document.createElement("span"); s.textContent = "live"; b.append(s); }
    const modes = host.availableDisplayModes || [];
    if (modes.includes("fullscreen") && host.displayMode !== "fullscreen") {
      const btn = document.createElement("button"); btn.textContent = "Side panel";
      btn.onclick = () => rpc("ui/request-display-mode", { mode: "fullscreen" }).then((r) => { host.displayMode = r && r.mode || host.displayMode; }).catch(() => {});
      b.append(btn);
    }
    if (projects.length > 1 || (projects.length === 1 && projects[0] !== args.cwd)) {
      const pick = document.createElement("select"); pick.title = "Project";
      const list = projects.includes(args.cwd) || !args.cwd ? projects : [args.cwd, ...projects];
      for (const p of list) { const o = document.createElement("option"); o.value = p; o.textContent = p.split("/").filter(Boolean).pop() || p; o.title = p; o.selected = p === args.cwd; pick.append(o); }
      pick.onchange = () => { args = { cwd: pick.value }; refresh(); };
      b.append(pick);
    }
    const again = document.createElement("button"); again.textContent = "Refresh"; again.onclick = refresh; b.append(again);
    document.body.append(b);
  }

  // 같은 지도면 다시 그리지 않는다. 다시 그릴 때는 스크롤 위치와 고른 노드를 되살린다 (새로 고침이 깜박이지 않게).
  let drawn = "";
  function draw(html) {
    if (html === drawn) return;
    drawn = html;
    const picked = document.querySelector("#detail .id");
    const keep = { id: picked && picked.textContent, y: window.scrollY, x: Array.from(document.querySelectorAll(".scroll"), (e) => e.scrollLeft) };
    const doc = new DOMParser().parseFromString(html, "text/html");
    document.querySelectorAll("[data-mshr-map]").forEach((n) => n.remove());
    for (const n of doc.head.querySelectorAll("style")) { const s = document.createElement("style"); s.dataset.mshrMap = ""; s.textContent = n.textContent; document.head.append(s); }
    document.body.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
    // innerHTML로 넣은 script는 돌지 않는다: 새로 만들어 실행한다.
    for (const old of document.body.querySelectorAll("script:not([type])")) {
      const s = document.createElement("script"); s.textContent = old.textContent; old.replaceWith(s);
    }
    if (keep.id) { const node = Array.from(document.querySelectorAll(".node")).find((e) => e.dataset.id === keep.id); if (node) node.dispatchEvent(new MouseEvent("click")); }
    document.querySelectorAll(".scroll").forEach((e, i) => { if (keep.x[i]) e.scrollLeft = keep.x[i]; });
    window.scrollTo(0, keep.y);
  }

  function show(result) {
    clearTimeout(timer);
    const data = (result && result.structuredContent) || {};
    const html = result && result._meta && result._meta["mshr/html"];
    // 최근 프로젝트를 못 찾아 기본 폴더를 본 결과에는 묶이지 않는다: 다음 새로 고침도 인자 없이 최근 프로젝트를 찾는다.
    const fellBack = data.error && data.picked === false;
    if (data.cwd && !fellBack) args = { cwd: data.cwd, ...(data.graph ? { graph: data.graph } : {}) };
    if (Array.isArray(data.projects)) projects = data.projects;
    if (html) draw(html);
    else {
      drawn = "";
      const p = document.createElement("p"); p.className = "mshr-empty";
      p.textContent = data.error || ((result && result.content || []).map((c) => c.text).join("\\n")) || "No graph yet.";
      document.body.replaceChildren(p);
    }
    applyTheme(); bar(!!data.live); resize();
    if (data.live) timer = setTimeout(refresh, 3000);
    else if (fellBack) timer = setTimeout(refresh, 5000); // msh가 처음 쓰이면 바로 보이게
  }

  function refresh() {
    rpc("tools/call", { name: "mshr_map", arguments: args }).then(show).catch(() => { timer = setTimeout(refresh, 10000); });
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined) {
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      return m.error ? p.reject(m.error) : p.resolve(m.result);
    }
    if (m.method === "ui/notifications/tool-result") return show(m.params);
    if (m.method === "ui/notifications/tool-input") { const a = m.params && m.params.arguments; if (a && a.cwd) args = a; return; }
    if (m.method === "ui/notifications/host-context-changed") { Object.assign(host, m.params); applyTheme(); return; }
    if (m.id !== undefined) post({ jsonrpc: "2.0", id: m.id, result: {} }); // ping, ui/resource-teardown 등
  });

  rpc("ui/initialize", {
    appInfo: { name: "mshr", version: VERSION },
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    protocolVersion: "2026-01-26",
  }).then((r) => { host = (r && r.hostContext) || {}; applyTheme(); notify("ui/notifications/initialized", {}); }).catch(() => {});
})();
</script>
</body></html>
`;
}
