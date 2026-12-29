import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claimForClient, claimOneForClient, deriveState, finishCommands, leadMessages, clientFinishHint, clientMoreHint, clientWaitHint, mshCommand, parseSubagent, projectRoot, type ClientConnector, type DispatchContext, type DispatchedClientTask, type Store } from "@mshr/core";
import t3code, { startCommand, WORKFLOW_FILE, workflowSource, workflowsDir } from "@mshr/t3code";
import { CLIENT_NAMES, CONNECTORS, connectorFor, detectClient, leadClientOf } from "./connectors.js";
import { UsageError } from "./input.js";
import { renderLeadMessage } from "./render.js";

type Out = (text: string, data: unknown) => void;

interface NextOptions {
  all?: boolean;
  only?: string;
  client?: string;
  limit?: string;
  more?: string;
  subagent?: string;
  provider?: string;
  workflow?: boolean;
}

function dispatchContext(root: string, client: string, opts: NextOptions): DispatchContext {
  const ctx: DispatchContext = { root: root, leadClient: leadClientOf() };
  if (opts.subagent !== undefined) {
    try {
      ctx.subagent = parseSubagent(opts.subagent);
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
    if (client === t3code.name) throw new UsageError("--client t3code uses --provider <instance id>, not --subagent");
  }
  if (opts.provider !== undefined) {
    ctx.provider = opts.provider.trim();
    if (!ctx.provider) throw new UsageError("--provider needs a provider instance id");
    if (client !== t3code.name) throw new UsageError("--provider is only used with --client t3code");
  }
  if (opts.workflow) {
    if (client !== t3code.name) throw new UsageError("--workflow is only used with --client t3code");
    ctx.includeSelection = true;
  }
  return ctx;
}

/**
 * msh next --client: 리드 몫으로 준비된 노드를 쥐고, 노드마다 그 클라이언트의 서브에이전트를 띄울 값을 돌려준다.
 * 클라이언트를 먼저 확인한다: 모르는 이름이면 아무것도 쥐지 않는다.
 */
export function nextForClient(store: Store, opts: NextOptions, out: Out): number {
  const name = opts.client ?? detectClient();
  if (name === undefined) {
    throw new UsageError(`--all hands nodes to your client's subagents: give --client ${CLIENT_NAMES} (or set MSHR_CLIENT)`);
  }
  let connector;
  try {
    connector = connectorFor(name);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const limitArg = opts.limit;
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  if (limitArg !== undefined && (!/^\d+$/.test(limitArg) || !Number.isSafeInteger(limit))) {
    throw new UsageError("--limit must be a non-negative integer");
  }
  const more = opts.more === undefined ? undefined : Number(opts.more);
  if (opts.more !== undefined && (!/^\d+$/.test(opts.more) || !Number.isSafeInteger(more))) {
    throw new UsageError("--more must be a non-negative integer: how many more steps each worker may take on its own");
  }
  // 리드는 자식이 끝나야 깨어난다. 자식이 이어서 일하면 그동안 준비된 다른 작업을 아무도 넘기지 못한다.
  if (more && connector.leadSleeps) throw new UsageError(`--more does not work with ${connector.name}: you wake only when a child ends, so let each child end after its step`);
  const ctx = dispatchContext(store.root, connector.name, opts);
  if (!opts.all) {
    const task = claimOneForClient(store, connector, { only: opts.only, ctx });
    if (task) {
      outputDispatch(connector, [task], { task, commands: finishCommands(task) }, out);
    } else {
      out("no agent node is ready", { client: connector.name, task: null });
    }
    return 0;
  }
  const tasks = claimForClient(store, connector, { limit, more, ctx });
  // 답을 기다리며 돌려놓은 노드는 여기 나오지 않는다. msh wait를 거치지 않는 리드(T3 Code)도 그 까닭을 보게 질문을 싣는다.
  const questions = leadMessages(deriveState(store.events()));
  const asked = questions.length ? { questions } : {};
  const notes = questions.flatMap(renderLeadMessage).join("\n");
  if (tasks.length) {
    outputDispatch(connector, tasks, { tasks, ...asked }, out, notes, more);
  } else {
    out([limit === 0 ? "no subagent slots available" : "no agent node is ready", notes].filter(Boolean).join("\n"), { client: connector.name, tasks: [], ...asked });
  }
  return 0;
}

function outputDispatch(connector: ClientConnector, tasks: DispatchedClientTask[], data: object, out: Out, notes = "", more = 0): void {
  // 넘긴 뒤 기다리는 법은 클라이언트마다 다를 수 있다 (T3 Code는 턴을 끝내면 깨운다): 커넥터가 정하지 않으면 공통 안내.
  const stop = tasks.filter((t) => t.stopFirst).map((t) => t.id);
  const first = stop.length ? `First follow stopFirst for ${stop.join(", ")}. ` : "";
  const hint = `${first}${connector.hint(tasks.length)} ${connector.waitHint ?? clientWaitHint} ${clientFinishHint}${more ? ` ${clientMoreHint}` : ""}`;
  const text = [
    `${tasks.length} node${tasks.length > 1 ? "s" : ""} for ${connector.name} subagents:`,
    ...tasks.flatMap((t) => [
      "", `## ${t.id}${t.model ? ` (model ${t.model})` : ""}: ${t.title}`,
      ...(t.stopFirst ? [`stopFirst: ${t.stopFirst}`] : []),
      ...(t.notices ?? []).map(n => `note: ${n}`),
      JSON.stringify(t.dispatch, null, 2),
      `releaseCommand: ${t.releaseCommand}`,
    ]),
    ...(notes ? ["", notes] : []),
    "",
    hint,
  ].join("\n");
  out(text, { client: connector.name, ...data, hint });
}

type FileState = { path: string; state: "written" | "unchanged" | "kept" };

/** base 아래에 파일을 쓴다. 같은 내용이면 그대로, 다른 내용이면 replace일 때만 덮는다. */
function writeSetupFiles(base: string, files: Record<string, string>, replace: boolean): FileState[] {
  const states: FileState[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const path = join(base, rel);
    const now = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (now === content) states.push({ path: rel, state: "unchanged" });
    else if (now !== undefined && !replace) states.push({ path: rel, state: "kept" });
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      states.push({ path: rel, state: "written" });
    }
  }
  return states;
}

export interface ConnectOptions {
  replace?: boolean;
  /** 실험 기능: T3 Code 워크플로 드라이버를 설치한다 (t3code만). */
  workflow?: boolean;
}

/** msh connect [client]: 서브에이전트 정의를 프로젝트에 쓰고 사용법을 보여 준다. 다른 내용의 파일은 --replace 없이 덮지 않는다. */
export function connect(given: string | undefined, opts: ConnectOptions, out: Out): number {
  const replace = opts.replace === true;
  const detected = detectClient();
  if (!given) {
    const rows = Object.values(CONNECTORS).map((c) => `  ${c.name.padEnd(12)} ${c.description}${c.name === detected ? "  (this session)" : ""}`);
    out(["clients:", ...rows, "", `install one: ${mshCommand("connect")} <client>`].join("\n"), {
      clients: Object.values(CONNECTORS).map((c) => ({ name: c.name, description: c.description })),
      ...(detected ? { detected } : {}),
    });
    return 0;
  }
  let connector;
  try {
    connector = connectorFor(given);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const root = projectRoot(process.cwd()) ?? process.cwd();
  if (opts.workflow) {
    if (connector.name !== t3code.name) throw new UsageError(`--workflow is a T3 Code feature: ${mshCommand(`connect ${t3code.name} --workflow`)}`);
    return connectT3Workflow(root, replace, out);
  }
  const files = writeSetupFiles(root, connector.setupFiles(), replace);
  const lines = files.map((f) =>
    f.state === "kept" ? `kept ${f.path} (it differs from the one msh writes; ${mshCommand(`connect ${connector.name} --replace`)} overwrites it)` : `${f.state} ${f.path}`,
  );
  out([...lines, "", connector.guide].join("\n"), { client: connector.name, root, files, guide: connector.guide });
  return 0;
}

/**
 * 실험 기능: T3 Code 워크플로 드라이버(mshr.ts)를 T3의 워크플로 폴더에 쓴다. 리드 없이 T3 서버가 그래프를 끝까지 민다.
 * 워크플로가 부를 msh는 지금 실행 중인 이 msh다 (T3 서버의 PATH에는 없을 수 있다).
 */
function connectT3Workflow(root: string, replace: boolean, out: Out): number {
  const dir = workflowsDir();
  const msh = [process.execPath, process.argv[1]!];
  const [file] = writeSetupFiles(dir, { [WORKFLOW_FILE]: workflowSource(msh) }, replace);
  const path = join(dir, WORKFLOW_FILE);
  const start = startCommand(root, process.env.MSHR_GRAPH?.trim() || "main");
  const lines = [
    "EXPERIMENTAL: T3 Code workflow driver for mshr graphs.",
    file!.state === "kept"
      ? `kept ${path} (it differs from the one msh writes; ${mshCommand(`connect ${t3code.name} --workflow --replace`)} overwrites it)`
      : `${file!.state} ${path}`,
    "",
    "1. Turn on Settings → Labs → Workflows in T3 Code (workflows are a T3 Labs feature).",
    `2. Start a run for this project:  ${start}`,
    "   input also takes provider (T3 provider instance id, default claudeAgent), model (needed for a provider without a known default), limit (a positive number of parallel nodes), agentTimeout, msh (argv).",
    "3. Follow it under Open workflows; a failed node shows up under Needs you (continue after fixing it, or stop).",
    "The graph state stays in .mshr/: msh status and msh map show the same run. Do not drive the same graph from a lead at the same time.",
  ];
  out(lines.join("\n"), { client: t3code.name, experimental: true, workflow: { path, state: file!.state, start } });
  return 0;
}
