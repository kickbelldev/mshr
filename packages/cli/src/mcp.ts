import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import { buildMapData, deriveState, graphRoot, mshCommand, pastMap, Store, type MapData } from "@mshr/core";
import { isMapViewUri, MAP_DATA_TOOL, MAP_IMAGE_TOOL, MAP_REPLY_TOOL, MAP_RUNS_TOOL, MAP_VIEW_MIME, MAP_VIEW_URI, type MapResult, mapViewHtml, nextMapQuery, type RunItem } from "@mshr/ui";

import { commandOf, waitBudgetMs } from "./argv.js";
import { renderStatus } from "./render.js";
import { missingGraphMessage, USAGE_EXIT } from "./input.js";
import { APP_ICON } from "./mcp-icons.js";
import { readMapImage } from "./map-image.js";
import { createReplier, type Replier } from "./map-reply.js";
import { spawnWorker } from "./spawn-worker.js";
import { recentFor, recentProjects } from "./recent.js";
import { createRunsReader } from "./runs.js";

/**
 * msh mcp: msh CLI를 감싼 얇은 로컬 MCP 서버 (stdio, 한 줄에 JSON-RPC 메시지 하나).
 *
 * 셸이 없는 데스크톱 앱(Claude 데스크톱의 채팅, ChatGPT 데스크톱)에서도 msh를 쓰게 하고,
 * 실행 지도(msh map)를 MCP Apps 화면(@mshr/ui)으로 내려준다. Claude는 이 화면을 대화 안이나 사이드 패널에,
 * ChatGPT는 사이드바 앱으로 띄운다. 명령은 CLI로 실행하고 지도 조회는 같은 Core와 상태 렌더러를 쓴다.
 */

type Json = Record<string, unknown>;
type RunResult = { code: number; stdout: string; stderr: string };

const CWD_PROP = {
  type: "string",
  description: "Absolute path of the project directory that holds (or will hold) .mshr/. Defaults to the server's working directory.",
};
const GRAPH_PROP = {
  type: "string",
  description: 'Named graph (msh -g <name>). "" for the default graph. Leave out to show the graph last used in that project.',
};

const svg = (text: string) => `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
export const ICONS = [{ src: svg(APP_ICON), mimeType: "image/svg+xml" }];

const mapMeta = {
  ui: { resourceUri: MAP_VIEW_URI },
  // ChatGPT·Codex 앱: 왼쪽 사이드바에 앱으로 띄운다 (Plugin Extensions의 global 진입점).
  // 사이드바에서 열 때는 인자가 {}로 온다: 마지막으로 쓴 프로젝트를 보여 준다.
  "openai/ui": { entrypoints: [{ type: "global" }] },
  // Antigravity 앱: 대화 옆 패널(aux_pane, 에이전트가 다시 부르면 열린 탭을 갱신)과 왼쪽 Plugins의 전체 화면(global).
  "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "mshr map" }, { type: "global", title: "mshr map" }] },
  "ui/resourceUri": MAP_VIEW_URI,
  "openai/outputTemplate": MAP_VIEW_URI,
  "openai/widgetAccessible": true,
};

export const TOOLS = [
  {
    name: "msh",
    title: "Run an msh command",
    description:
      "Run the msh task graph CLI in a project directory and return its output. Pass the arguments after `msh`, for example " +
      '["plan","mshr.yaml"], ["run"], ["wait","--timeout","60"], ["next"], ["done","review","--claim","<token>","--summary","..."], ["status"]. ' +
      'Read ["skill"] to plan and dispatch work, or ["skill","inspect"] to inspect an existing graph. Long-running commands (wait) block up to their timeout.',
    inputSchema: {
      type: "object",
      properties: {
        args: { type: "array", items: { type: "string" }, description: "Arguments after msh." },
        cwd: { ...CWD_PROP, description: "Absolute path of the project directory that holds (or will hold) .mshr/. Always pass it: the server's own working directory is usually not the project." },
        input: { type: "string", description: 'Text for the command\'s standard input, e.g. the graph YAML or JSON for ["plan","-"].' },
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
  {
    name: MAP_DATA_TOOL,
    title: "Read the msh run map data",
    description: "Map data for the mshr map screen. The screen calls it itself; agents should call mshr_map instead.",
    inputSchema: { type: "object", properties: { cwd: CWD_PROP, graph: GRAPH_PROP, plan: { type: "string", description: "Plan ID of an earlier run. Leave out for the current plan." } } },
    annotations: { title: "mshr map data", readOnlyHint: true },
    // 화면만 부르는 도구: MCP Apps의 visibility와 OpenAI의 private 표시로 모델에게서 숨긴다.
    _meta: { ui: { visibility: ["app"] }, "openai/visibility": "private", "openai/widgetAccessible": true },
  },
  {
    name: MAP_RUNS_TOOL,
    title: "List recent msh runs",
    description: "Lists the runs of recently used projects and how each one ended, for the mshr map screen. The screen calls it itself; agents should use msh projects and msh status instead.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "mshr runs", readOnlyHint: true },
    _meta: { ui: { visibility: ["app"] }, "openai/visibility": "private", "openai/widgetAccessible": true },
  },
  {
    name: MAP_IMAGE_TOOL,
    title: "Read an image on the msh run map",
    description: "Reads an image that a message or summary on the mshr map refers to. The screen calls it itself; agents should open the file instead.",
    inputSchema: { type: "object", properties: { cwd: CWD_PROP, graph: GRAPH_PROP, src: { type: "string" } }, required: ["cwd", "graph", "src"] },
    annotations: { title: "mshr map image", readOnlyHint: true },
    _meta: { ui: { visibility: ["app"] }, "openai/visibility": "private", "openai/widgetAccessible": true },
  },
  {
    name: MAP_REPLY_TOOL,
    title: "Record the user's reply",
    description:
      "Records what the user pressed or typed on the mshr map screen. Only the screen calls it, after the user acts. " +
      "Agents must never call it: use msh answer, msh approve or msh reject to pass on what the user told you.",
    inputSchema: {
      type: "object",
      properties: { cwd: CWD_PROP, graph: GRAPH_PROP, plan: { type: "string" }, reply: { type: "object" } },
      required: ["cwd", "graph", "plan", "reply"],
    },
    annotations: { title: "mshr reply", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] }, "openai/visibility": "private", "openai/widgetAccessible": true },
  },
];

export async function serveMcp(cli: string, version: string): Promise<void> {
  const run = (args: string[], cwd: string, timeoutMs: number, input?: string, peek = false) =>
    new Promise<RunResult>((done) => {
      // 화면이 스스로 읽는 조회(peek)는 에이전트 세션의 마지막 호출로 적지 않는다 (trace.ts).
      const env = peek ? { ...process.env, MSHR_NO_TRACE: "1" } : process.env;
      const child = execFile(process.execPath, [cli, ...args], { cwd, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        done({ code, stdout: String(stdout), stderr: String(stderr) || (err && typeof err.code !== "number" ? err.message : "") });
      });
      // 표준 입력은 받은 글을 넘기고 바로 닫는다: plan -처럼 입력을 읽는 명령이 기다리다 멈추지 않게.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input ?? "");
    });

  const send = (msg: Json) => process.stdout.write(JSON.stringify(msg) + "\n");
  const handler = mcpHandler({ version, run, readMap: createInProcessMapReader(), readRuns: createRunsReader(), reply: createReplier((store, plan) => spawnWorker(cli, store, plan)) });
  const rl = createInterface({ input: process.stdin });
  // 읽는 앱이 꺼져 답을 못 쓰면(EPIPE) 입력이 닫힌 것과 같다. 더 받지 않고, 하던 명령은 끝까지 둔다.
  process.stdout.on("error", () => rl.close());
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

export type MapReadResult =
  | { kind: "status"; text: string }
  | { kind: "map"; map: MapData }
  | { kind: "absent"; message: string }
  | { kind: "error"; message: string };
/** plan: 지난 실행을 볼 때만. */
export type MapReader = (cwd: string, graph: string | undefined, withMap: boolean, plan?: string) => Promise<MapReadResult> | MapReadResult;

export function createInProcessMapReader(): MapReader {
  const stores = new Map<string, Store>();
  return (cwd, graph, withMap, plan) => {
    try {
      const dir = resolve(cwd);
      if (!statSync(dir).isDirectory()) return { kind: "error", message: `not a directory: ${dir}` };
      const name = graph && graph !== "main" ? graph : undefined;
      const root = graphRoot(dir, name);
      if (root === null || !Store.has(root, name)) {
        if (root !== null) stores.delete(`${root}\0${name ?? ""}`);
        return { kind: "absent", message: missingGraphMessage(root, name) };
      }

      const key = `${root}\0${name ?? ""}`;
      let store = stores.get(key);
      if (!store) {
        store = new Store(root, name ?? null);
        if (stores.size >= 64) stores.delete(stores.keys().next().value!);
        stores.set(key, store);
      }
      const events = store.events();
      if (!withMap) return { kind: "status", text: renderStatus(deriveState(events), events, name ?? "") };
      const map = (plan && pastMap(events, store.graph, plan)) || buildMapData(events, store.graph);
      return map ? { kind: "map", map } : { kind: "absent", message: `no graph: ${mshCommand("plan", name ?? "")} first` };
    } catch (error) {
      return { kind: "error", message: clip(error instanceof Error ? error.message : String(error), 4000) };
    }
  };
}

type Deps = {
  /** 화면에서 온 사용자의 답을 기록한다. */
  reply?: Replier;
  readMap?: MapReader;
  /** 최근 프로젝트들의 작업 목록. */
  readRuns?: () => RunItem[];
  version: string;
  /** peek: 화면이 스스로 읽는 조회 (에이전트의 호출로 적지 않는다) */
  run: (args: string[], cwd: string, timeoutMs: number, input?: string, peek?: boolean) => Promise<RunResult>;
};

/** 긴 글은 끝부분만 남긴다 (오류는 대개 끝에 있다). */
export const clip = (s: string, max: number): string => (s.length <= max ? s : `…${s.slice(s.length - max)}`);

const parseJson = (s: string): unknown => {
  try {
    return s.trim() ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

const text = (r: RunResult) => [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || `(exit ${r.code})`;

function commandMapReader(run: Deps["run"]): MapReader {
  return async (cwd, graph, withMap) => {
    const args = ["-C", cwd, ...(graph ? ["-g", graph] : []), ...(withMap ? ["map", "--json"] : ["status"])];
    const r = await run(args, cwd, 30_000, undefined, true);
    if (r.code === USAGE_EXIT) return { kind: "absent", message: text(r).split("\n")[0]!.replace(/^msh: /, "") };
    if (!withMap) return r.code === 0 ? { kind: "status", text: text(r) } : { kind: "error", message: clip(text(r), 4000) };
    const map = parseJson(r.code === 0 ? r.stdout : "") as MapData | null;
    if (Array.isArray(map?.nodes)) return { kind: "map", map };
    const why = r.code === 0 ? "unreadable output" : `exit ${r.code}${r.stderr.trim() ? `: ${clip(r.stderr.trim(), 2000)}` : ""}`;
    return { kind: "error", message: `Could not build the map (${why})` };
  };
}

/** 메시지 하나에 대한 응답 (알림이면 undefined). */
export function mcpHandler({ version, run, readMap = commandMapReader(run), readRuns, reply }: Deps) {
  // 프로젝트를 안 주면(사이드바에서 인자 없이 열 때) 최근에 msh를 쓴 프로젝트를 본다.
  const given = (cwd: unknown): cwd is string => typeof cwd === "string" && cwd !== "";
  // 지도가 볼 프로젝트와 그래프: 받은 것, 아니면 최근에 msh를 쓴 프로젝트.
  // graph를 안 받았을 때만(처음 열 때, 프로젝트를 고를 때) 그 프로젝트에서 마지막으로 쓴 그래프를 고른다.
  // ""는 기본 그래프를 보고 있다는 뜻이다: 화면이 새로 고칠 때 이렇게 보내 최근 그래프로 바뀌지 않게 한다.
  const target = (cwd: unknown, graph: unknown): { cwd: string; graph?: string } => {
    const chosen = typeof graph === "string";
    const g = chosen && graph !== "" ? graph : undefined;
    const dir = given(cwd) ? cwd : (recentProjects()[0]?.path ?? process.cwd());
    // 받은 폴더의 가장 가까운 프로젝트 루트를 먼저 정하고, 그 루트에서 마지막으로 쓴 그래프만 쓴다 (recentFor).
    return { cwd: dir, graph: chosen ? g : recentFor(dir)?.graph };
  };
  /**
   * 지도 조회. 무엇을 볼지(target) → 읽기(물려받은 환경 없이) → 결과 한 가지 모양으로.
   * mshr_map은 에이전트가 부르는 도구다: 상태 글과 볼 대상만 돌려주고 화면을 띄운다.
   * 화면은 그 결과로 볼 대상을 정한 뒤 MAP_DATA_TOOL을 불러 지도 데이터(structuredContent.map)와 다시 읽을 간격을 받는다.
   */
  async function mapTool(args: Json, withMap: boolean): Promise<MapResult> {
    const picked = target(args.cwd, args.graph);
    const { cwd } = picked;
    let graph = picked.graph;
    const plan = typeof args.plan === "string" && args.plan ? args.plan : undefined;
    let r = await readMap(cwd, graph, withMap, plan);
    // 최근 기록에서 고른 그래프가 그새 지워졌으면 기본 그래프로 다시 본다 (없는 그래프에 묶여 오류만 보이지 않게).
    // 그래프가 없을 때만이다: 큰 그래프를 읽다 시간이 넘친 것 같은 일시적 실패로는 보던 그래프를 바꾸지 않는다.
    if (r.kind === "absent" && graph !== undefined && typeof args.graph !== "string") {
      graph = undefined;
      r = await readMap(cwd, undefined, withMap);
    }
    const selection = { cwd, picked: given(args.cwd), graph: r.kind === "absent" && typeof args.graph !== "string" ? null : graph ?? "" };
    // 지난 실행을 보고 있으면 다음에도 그 실행을 본다. 그 계획이 지금 계획이거나 없어졌으면 지금 계획을 따라간다.
    const past = r.kind === "map" && r.map.past ? { plan } : {};
    const base = { ...selection, nextQuery: { ...nextMapQuery(selection, r.kind === "absent"), ...past } };
    // 실패는 한 모양으로: 이유(error), 오류인지. 그래프가 생기거나 일시적 실패가 풀리면 보이도록 화면은 계속 다시 읽는다.
    const failed = (message: string, isError: boolean, absent = false) => ({
      content: [{ type: "text", text: message }],
      structuredContent: { ...base, live: false, open: true, error: message, ...(absent ? { absent } : {}) },
      ...(isError ? { isError: true } : {}),
    });
    // 그래프가 아직 없는 것은 오류가 아니다 (사이드바에서 처음 열었을 때, 계획 전 등).
    if (r.kind === "absent") return failed(`No msh graph in ${cwd}${graph ? ` (graph ${graph})` : ""} yet. ${r.message}`, false, true);
    if (r.kind === "error") return failed(r.message, true);
    if (r.kind === "status") return { content: [{ type: "text", text: r.text }], structuredContent: { ...base, status: r.text } };
    const { map } = r;
    // 다시 읽을지는 화면에 그릴 바로 그 지도 데이터가 정한다 (core의 paceOf: Claude 패널도 같은 값을 쓴다).
    return {
      content: [{ type: "text", text: `Map data for ${cwd}${graph ? ` (graph ${graph})` : ""}: ${map.nodes.length} node${map.nodes.length === 1 ? "" : "s"}.` }],
      structuredContent: { ...base, live: map.pace === "fast", open: map.pace !== "stop", map },
    };
  }

  async function callTool(name: string, args: Json): Promise<Json | MapResult> {
    if (name === "msh") {
      // 명령은 받은 폴더나 서버의 작업 폴더에서 돈다. 최근 프로젝트로 넘어가지 않는다 (다른 그래프를 바꾸지 않게).
      const cwd = given(args.cwd) ? args.cwd : process.cwd();
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const command = commandOf(argv);
      if (command === "mcp") return { content: [{ type: "text", text: "msh mcp is this server" }], isError: true };
      if (command === "map" && argv.includes("--serve")) return { content: [{ type: "text", text: "msh map --serve keeps running; call mshr_map to show the map in this app" }], isError: true };
      // wait, work, ask --wait는 스스로 기다리고 run --foreground는 끝날 때까지 돈다: 명령마다 기다릴 시간을 따로 잡는다.
      // 폴더를 받았으면 -C로 넘긴다: 서버가 물려받은 MSHR_ROOT·MSHR_GRAPH(멤버 세션 등)가 그 프로젝트를 덮지 못한다 (CLI의 규칙).
      const r = await run(given(args.cwd) ? ["-C", args.cwd, ...argv] : argv, cwd, waitBudgetMs(argv), typeof args.input === "string" ? args.input : undefined);
      return { content: [{ type: "text", text: text(r) }], ...(r.code !== 0 ? { isError: true } : {}) };
    }
    if (name === "mshr_map") return mapTool(args, false);
    if (name === MAP_DATA_TOOL) return mapTool(args, true);
    if (name === MAP_RUNS_TOOL && readRuns) {
      const runs = readRuns();
      return { content: [{ type: "text", text: `${runs.length} run${runs.length === 1 ? "" : "s"}` }], structuredContent: { runs } };
    }
    if (name === MAP_IMAGE_TOOL) {
      const { cwd, graph, src, plan } = args;
      const r = given(cwd) && typeof graph === "string" && typeof src === "string" ? await readMap(cwd, graph || undefined, true, typeof plan === "string" ? plan : undefined) : undefined;
      const image = r?.kind === "map" ? readMapImage(graphRoot(resolve(cwd as string), graph as string)!, r.map, src as string) : undefined;
      return { content: [{ type: "text", text: image ? "image" : "no such image on this map" }], structuredContent: image ? { image } : {} };
    }
    if (name === MAP_REPLY_TOOL && reply) {
      const { status, message } = reply(args);
      return { content: [{ type: "text", text: message }], structuredContent: { reply: status }, ...(status === "failed" ? { isError: true } : {}) };
    }
    return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
  }

  return async function handle(msg: Json): Promise<Json | undefined> {
    const { id, method } = msg;
    const params = (msg.params ?? {}) as Json;
    if (id === undefined || id === null) return undefined; // 알림 (notifications/initialized 등)
    const ok = (result: Json | MapResult) => ({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        return ok({
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "mshr", title: "mshr", version, icons: ICONS, websiteUrl: "https://github.com/kickbelldev/mshr" },
          instructions:
            'mshr runs multi-step work as a task graph. Call msh with ["skill"] to plan and run work, or ["skill","inspect"] for handoff and diagnosis. ' +
            "Call mshr_map to show the user the run map.",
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
        return ok({ resources: [{ uri: MAP_VIEW_URI, name: "mshr map", mimeType: MAP_VIEW_MIME, description: "Live run map of an msh task graph" }] });
      case "resources/templates/list":
        return ok({ resourceTemplates: [] });
      case "resources/read":
        if (!isMapViewUri(params.uri)) return { jsonrpc: "2.0", id, error: { code: -32002, message: `unknown resource: ${String(params.uri)}` } };
        return ok({
          contents: [
            {
              uri: params.uri,
              mimeType: MAP_VIEW_MIME,
              text: mapViewHtml(version),
              _meta: { ui: { prefersBorder: false }, "openai/widgetPrefersBorder": false },
            },
          ],
        });
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${String(method)}` } };
    }
  };
}
