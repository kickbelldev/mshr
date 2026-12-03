import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

import { commandOf, waitBudgetMs } from "./argv.js";
import { USAGE_EXIT } from "./input.js";
import { scriptJson, scriptSafe } from "./map.js";
import { APP_ICON } from "./mcp-icons.js";
import { recentFor, recentProjects, recordProject } from "./recent.js";
import { MAP_UI_CSS, MAP_UI_JS } from "./ui.generated.js";

/**
 * msh mcp: msh CLI를 감싼 얇은 로컬 MCP 서버 (stdio, 한 줄에 JSON-RPC 메시지 하나).
 *
 * 셸이 없는 데스크톱 앱(Claude 데스크톱의 채팅, ChatGPT 데스크톱)에서도 msh를 쓰게 하고,
 * 실행 지도(msh map)를 MCP Apps 화면으로 내려준다. Claude는 이 화면을 대화 안이나 사이드 패널에,
 * ChatGPT는 사이드바 앱으로 띄운다. 도구는 모두 msh 명령을 그대로 부른다 (상태·규칙은 CLI 한 곳에만).
 */

/**
 * 지도 화면의 주소. 화면 코드가 바뀌면 주소도 바뀐다: ChatGPT·Codex는 화면 HTML을 주소로 캐시해서,
 * 같은 주소면 플러그인을 다시 설치해도 옛 화면을 그대로 띄운다.
 */
export const MAP_URI = `ui://mshr/map-${createHash("sha256").update(MAP_UI_JS).update(MAP_UI_CSS).digest("hex").slice(0, 12)}.html`;
/** 옛 주소를 기억하는 호스트에도 지금 화면을 준다. */
const LEGACY_MAP_URI = "ui://mshr/map.html";
/**
 * 지도 화면이 그릴 데이터를 받는 유일한 길. 화면(ui/bridge.ts)이 직접 불러 structuredContent.map으로 받는다.
 * 도구 결과의 _meta에 싣지 않는다: ChatGPT·Codex의 MCP Apps 브리지는 화면에 넘기는 결과에서 _meta를 버린다.
 */
export const MAP_DATA_TOOL = "mshr_map_data";
const UI_MIME = "text/html;profile=mcp-app";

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
    inputSchema: { type: "object", properties: { cwd: CWD_PROP, graph: GRAPH_PROP } },
    annotations: { title: "mshr map data", readOnlyHint: true },
    // 화면만 부르는 도구: MCP Apps의 visibility와 OpenAI의 private 표시로 모델에게서 숨긴다.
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

/** 메시지 하나에 대한 응답 (알림이면 undefined). 테스트에서 run을 바꿔 끼운다. */
export function mcpHandler({ version, run }: Deps) {
  const graphArgs = (graph: unknown) => (typeof graph === "string" && graph !== "" ? ["-g", graph] : []);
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
  const projects = () => recentProjects().slice(0, 10).map((p) => p.path);
  /**
   * 볼 그래프가 없다: 프로젝트(.mshr/)나 그래프가 없거나 아직 계획 전이다. msh는 이런 사용 오류를 종료 코드 2로 끝낸다.
   * 두 도구가 이 한 가지 판정만 쓴다 (기본 그래프로 돌아갈지, 오류로 보일지).
   */
  const absent = (r: RunResult) => r.code === USAGE_EXIT;
  const firstLine = (t: string) => t.split("\n")[0]!.replace(/^msh: /, "");
  const text = (r: RunResult) => [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || `(exit ${r.code})`;

  /**
   * 지도 조회. 무엇을 볼지(target) → 읽기(물려받은 환경 없이) → 결과 한 가지 모양으로.
   * mshr_map은 에이전트가 부르는 도구다: 상태 글과 볼 대상만 돌려주고 화면을 띄운다.
   * 화면은 그 결과로 볼 대상을 정한 뒤 MAP_DATA_TOOL을 불러 지도 데이터(structuredContent.map)와 다시 읽을 간격을 받는다.
   */
  async function mapTool(args: Json, withMap: boolean): Promise<Json> {
    const picked = target(args.cwd, args.graph);
    const { cwd } = picked;
    const read = (gr: string | undefined) => run(["-C", cwd, ...graphArgs(gr), ...(withMap ? ["map", "--json"] : ["status"])], cwd, 30_000, undefined, true);
    let graph = picked.graph;
    let r = await read(graph);
    // 최근 기록에서 고른 그래프가 그새 지워졌으면 기본 그래프로 다시 본다 (없는 그래프에 묶여 오류만 보이지 않게).
    // 그래프가 없을 때만이다: 큰 그래프를 읽다 시간이 넘친 것 같은 일시적 실패로는 보던 그래프를 바꾸지 않는다.
    if (absent(r) && graph !== undefined && typeof args.graph !== "string") {
      graph = undefined;
      r = await read(undefined);
    }
    const base = { cwd, picked: given(args.cwd), graph: absent(r) && typeof args.graph !== "string" ? null : graph ?? "", projects: projects() };
    // 실패는 한 모양으로: 이유(error), 오류인지. 그래프가 생기거나 일시적 실패가 풀리면 보이도록 화면은 계속 다시 읽는다.
    const failed = (message: string, isError: boolean) => ({
      content: [{ type: "text", text: message }],
      structuredContent: { ...base, live: false, open: true, error: message },
      ...(isError ? { isError: true } : {}),
    });
    // 그래프가 아직 없는 것은 오류가 아니다 (사이드바에서 처음 열었을 때, 계획 전 등).
    if (absent(r)) return failed(`No msh graph in ${cwd}${graph ? ` (graph ${graph})` : ""} yet. ${firstLine(text(r))}`, false);
    if (!withMap) {
      if (r.code !== 0) return failed(clip(text(r), 4000), true);
      return { content: [{ type: "text", text: text(r) }], structuredContent: { ...base, status: text(r) } };
    }
    const map = parseJson(r.code === 0 ? r.stdout : "") as { nodes?: unknown[]; pace?: string } | null;
    if (!Array.isArray(map?.nodes)) {
      // 지도를 못 만들었다 (출력이 너무 큼 등). stdout(잘린 지도일 수 있다)은 싣지 않는다.
      const why = r.code === 0 ? "unreadable output" : `exit ${r.code}${r.stderr.trim() ? `: ${clip(r.stderr.trim(), 2000)}` : ""}`;
      return failed(`Could not build the map (${why})`, true);
    }
    // 다시 읽을지는 화면에 그릴 바로 그 지도 데이터가 정한다 (core의 paceOf: Claude 패널도 같은 값을 쓴다).
    return {
      content: [{ type: "text", text: `Map data for ${cwd}${graph ? ` (graph ${graph})` : ""}: ${map.nodes.length} node${map.nodes.length === 1 ? "" : "s"}.` }],
      structuredContent: { ...base, live: map.pace === "fast", open: map.pace !== "stop", map },
    };
  }

  async function callTool(name: string, args: Json): Promise<Json> {
    if (name === "msh") {
      // 명령은 받은 폴더나 서버의 작업 폴더에서 돈다. 최근 프로젝트로 넘어가지 않는다 (다른 그래프를 바꾸지 않게).
      const cwd = given(args.cwd) ? args.cwd : process.cwd();
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const command = commandOf(argv);
      if (command === "mcp") return { content: [{ type: "text", text: "msh mcp is this server" }], isError: true };
      // wait, work, ask --wait는 스스로 기다리고 run --foreground는 끝날 때까지 돈다: 명령마다 기다릴 시간을 따로 잡는다.
      // 폴더를 받았으면 -C로 넘긴다: 서버가 물려받은 MSHR_ROOT·MSHR_GRAPH(멤버 세션 등)가 그 프로젝트를 덮지 못한다 (CLI의 규칙).
      const r = await run(given(args.cwd) ? ["-C", args.cwd, ...argv] : argv, cwd, waitBudgetMs(argv), typeof args.input === "string" ? args.input : undefined);
      return { content: [{ type: "text", text: text(r) }], ...(r.code !== 0 ? { isError: true } : {}) };
    }
    if (name === "mshr_map") return mapTool(args, false);
    if (name === MAP_DATA_TOOL) return mapTool(args, true);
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
        if (params.uri !== MAP_URI && params.uri !== LEGACY_MAP_URI) return { jsonrpc: "2.0", id, error: { code: -32002, message: `unknown resource: ${String(params.uri)}` } };
        return ok({
          contents: [
            {
              uri: params.uri,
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

/** MCP Apps 화면: 지도 UI(packages/cli/ui)와 호스트 연결(ui/bridge.ts)을 한 장에 싣는다. */
export function mapView(version: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>mshr map</title>
<style>${MAP_UI_CSS}</style>
</head>
<body><div id="app"></div>
<script>${scriptSafe(MAP_UI_JS)}</script>
<script>mshrMap.connect(document.getElementById("app"), ${scriptJson(version)});</script>
</body></html>
`;
}
