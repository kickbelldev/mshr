import { execFile } from "node:child_process";
import { sep } from "node:path";
import { createInterface } from "node:readline";

import { commandOf, waitBudgetMs } from "./argv.js";
import { scriptJson, scriptSafe } from "./map.js";
import { APP_ICON } from "./mcp-icons.js";
import { recentProjects, recordProject } from "./recent.js";
import { MAP_UI_CSS, MAP_UI_JS } from "./ui.generated.js";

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
const DONE = new Set(["succeeded", "cached", "failed", "skipped", "removed", "blocked"]);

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
];

export async function serveMcp(cli: string, version: string): Promise<void> {
  const run = (args: string[], cwd: string, timeoutMs: number, input?: string, pinned = false) =>
    new Promise<RunResult>((done) => {
      // 호출이 프로젝트를 정했으면 서버가 물려받은 MSHR_ROOT·MSHR_GRAPH(멤버 세션 등)가 그 프로젝트를 덮지 않게 뺀다.
      const env = { ...process.env };
      if (pinned) {
        delete env.MSHR_ROOT;
        delete env.MSHR_GRAPH;
      }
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
  /** pinned: 호출이 프로젝트(와 그래프)를 정했다. 상속한 MSHR_ROOT·MSHR_GRAPH를 쓰지 않는다. */
  run: (args: string[], cwd: string, timeoutMs: number, input?: string, pinned?: boolean) => Promise<RunResult>;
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
    const recent = recentProjects();
    const dir = given(cwd) ? cwd : (recent[0]?.path ?? process.cwd());
    // 받은 폴더가 프로젝트 안의 하위 폴더여도 그 프로젝트의 기록을 쓴다 (msh도 위로 올라가며 .mshr/를 찾는다).
    const inside = (p: string) => dir === p || dir.startsWith(p.endsWith(sep) ? p : p + sep);
    const hit = recent.filter((p) => inside(p.path)).sort((a, b) => b.path.length - a.path.length)[0];
    return { cwd: dir, graph: chosen ? g : hit?.graph };
  };
  const projects = () => recentProjects().slice(0, 10).map((p) => p.path);
  const text = (r: RunResult) => [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || `(exit ${r.code})`;

  async function callTool(name: string, args: Json): Promise<Json> {
    if (name === "msh") {
      // 명령은 받은 폴더나 서버의 작업 폴더에서 돈다. 최근 프로젝트로 넘어가지 않는다 (다른 그래프를 바꾸지 않게).
      const cwd = given(args.cwd) ? args.cwd : process.cwd();
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const command = commandOf(argv);
      if (command === "mcp") return { content: [{ type: "text", text: "msh mcp is this server" }], isError: true };
      // wait, work, ask --wait는 스스로 기다리고 run --foreground는 끝날 때까지 돈다: 명령마다 기다릴 시간을 따로 잡는다.
      const r = await run(argv, cwd, waitBudgetMs(argv), typeof args.input === "string" ? args.input : undefined, given(args.cwd));
      return { content: [{ type: "text", text: text(r) }], ...(r.code !== 0 ? { isError: true } : {}) };
    }
    if (name === "mshr_map") {
      // 지도는 보기만 한다: 폴더를 안 받으면(사이드바) 최근에 msh를 쓴 프로젝트를 보여 준다.
      const picked = target(args.cwd, args.graph);
      const { cwd } = picked;
      let graph = picked.graph;
      // 지도는 프로젝트와 그래프를 스스로 정한다: 물려받은 환경을 쓰지 않는다.
      const read = (gr: string | undefined) =>
        Promise.all([run([...graphArgs(gr), "status"], cwd, 30_000, undefined, true), run([...graphArgs(gr), "map", "--json"], cwd, 30_000, undefined, true)]);
      let [status, page] = await read(graph);
      // 최근 기록에서 고른 그래프가 그새 지워졌으면 기본 그래프로 다시 본다 (없는 그래프에 묶여 계속 오류만 보이지 않게).
      if (status.code !== 0 && graph !== undefined && typeof args.graph !== "string") {
        graph = undefined;
        [status, page] = await read(undefined);
      }
      if (status.code !== 0) {
        // 그래프가 아직 없는 것은 오류가 아니다 (사이드바에서 처음 열었을 때 등).
        const noGraph = /no \.mshr\/ found|no graph/.test(text(status));
        const message = noGraph
          ? `No msh graph in ${cwd} yet. Ask the agent to plan and run one with msh; the map shows the most recent project here.`
          : text(status);
        return {
          content: [{ type: "text", text: message }],
          // picked: 프로젝트를 받았는지. 안 받았는데 그래프도 없으면 화면은 이 cwd에 묶이지 않고 다시 최근 프로젝트를 찾는다.
          structuredContent: { cwd, picked: given(args.cwd), graph: graph ?? "", live: false, error: message, projects: projects() },
          ...(noGraph ? {} : { isError: true }),
        };
      }
      // 다시 읽을지는 화면에 그릴 바로 그 지도 데이터로 정한다 (따로 읽은 상태와 어긋나 running에서 멈추지 않게).
      const map = parseJson(page.code === 0 ? page.stdout : "") as { nodes?: { status: string }[] } | null;
      if (!Array.isArray(map?.nodes)) {
        // 상태는 읽혔는데 지도만 못 만들었다 (출력이 너무 큼 등): 이유를 화면에 보이고 조금 뒤 다시 읽는다.
        // stdout(잘린 지도 JSON일 수 있다)은 싣지 않는다: 오류 출력 끝부분과 종료 사유만, 길이를 제한해서.
        const why = page.code === 0 ? "unreadable output" : `exit ${page.code}${page.stderr.trim() ? `: ${clip(page.stderr.trim(), 2000)}` : ""}`;
        const message = `Could not build the map (${why})`;
        return {
          content: [{ type: "text", text: `${clip(text(status), 4000)}\n\n${message}` }],
          structuredContent: { cwd, picked: given(args.cwd), graph: graph ?? "", live: false, open: true, error: message, projects: projects() },
          isError: true,
        };
      }
      const nodes = map.nodes;
      const live = nodes.some((n) => LIVE.has(n.status));
      // 아직 안 끝난 노드가 있으면(시작 전, 에이전트 대기) 곧 움직일 수 있다: 화면이 덜 자주 다시 읽는다.
      const open = nodes.some((n) => !DONE.has(n.status));
      return {
        content: [{ type: "text", text: text(status) }],
        structuredContent: { cwd, picked: given(args.cwd), graph: graph ?? "", live, open, status: text(status), projects: projects() },
        // 지도 데이터는 화면만 쓴다: 모델 컨텍스트에 넣지 않게 _meta에 둔다.
        _meta: { "mshr/map": map },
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
