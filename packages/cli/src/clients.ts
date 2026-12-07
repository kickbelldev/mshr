import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claimForClient, clientFinishHint, clientWaitHint, mshCommand, projectRoot, type Store } from "@mshr/core";
import t3code, { startCommand, WORKFLOW_FILE, workflowSource, workflowsDir } from "@mshr/t3code";
import { CLIENT_NAMES, CONNECTORS, connectorFor, detectClient } from "./connectors.js";
import { UsageError } from "./input.js";

type Out = (text: string, data: unknown) => void;

/**
 * msh next --all: 리드 몫으로 준비된 노드를 모두 쥐고, 노드마다 그 클라이언트의 서브에이전트를 띄울 값을 돌려준다.
 * 클라이언트를 먼저 확인한다: 모르는 이름이면 아무것도 쥐지 않는다.
 */
export function nextForClient(store: Store, given: string | undefined, limitArg: string | undefined, subagent: string | undefined, out: Out): number {
  const name = given ?? detectClient();
  if (!name) {
    throw new UsageError(`--all hands nodes to your client's subagents: give --client ${CLIENT_NAMES} (or set MSHR_CLIENT)`);
  }
  let connector;
  try {
    connector = connectorFor(name);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  if (limitArg !== undefined && (!/^\d+$/.test(limitArg) || !Number.isSafeInteger(limit))) {
    throw new UsageError("--limit must be a non-negative integer");
  }
  if (subagent !== undefined && !subagent.trim()) throw new UsageError("--subagent needs a subagent type");
  // 프롬프트는 dispatch 안에 한 번만 싣는다 (클라이언트 도구 인자 그대로).
  const ctx = { root: store.root, ...(subagent !== undefined ? { subagent: subagent.trim() } : {}) };
  const tasks = claimForClient(store, connector.name, { limit }).map(({ prompt: _prompt, ...t }) => ({ ...t, dispatch: connector.dispatch({ ...t, prompt: _prompt }, ctx) }));
  if (tasks.length === 0) {
    out(limit === 0 ? "no subagent slots available" : "no agent node is ready", { client: connector.name, tasks: [] });
    return 0;
  }
  // 넘긴 뒤 기다리는 법은 클라이언트마다 다를 수 있다 (T3 Code는 턴을 끝내면 깨운다): 커넥터가 정하지 않으면 공통 안내.
  const hint = `${connector.hint(tasks.length)} ${connector.waitHint ?? clientWaitHint} ${clientFinishHint}`;
  const text = [
    `${tasks.length} node${tasks.length > 1 ? "s" : ""} for ${connector.name} subagents:`,
    ...tasks.flatMap((t) => ["", `## ${t.id}${t.model ? ` (model ${t.model})` : ""}: ${t.title}`, JSON.stringify(t.dispatch, null, 2), `releaseCommand: ${t.releaseCommand}`]),
    "",
    hint,
  ].join("\n");
  out(text, { client: connector.name, tasks, hint });
  return 0;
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
