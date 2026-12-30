#!/usr/bin/env node
import { commandOf, parseCli, READ_ONLY } from "./argv.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Store, assertValidGraphName, graphName, graphRoot, InvalidGraphNameError, MissingResult, projectRoot } from "@mshr/core";
import { readWork, workIdOf } from "@mshr/project";
import { enterDir, missingGraphMessage, readInput, USAGE_EXIT, UsageError } from "./input.js";
import { serveMcp } from "./mcp.js";
import { recentFor, recentProjects, recordProject } from "./recent.js";
import { lastCall, recordCall, recordPath, sessionOf } from "./trace.js";
import { connect } from "./clients.js";
import { setup } from "./setup.js";
import { contextCommand } from "./context.js";
import { skillsCommand } from "./skills.js";
import { spawnWorker } from "./spawn-worker.js";
import { agentCommands } from "./commands-agent.js";
import { inspectionCommands } from "./commands-inspect.js";
import { graphCommands } from "./commands-graph.js";
import { HELP, helpFor, skillPath, VERSION } from "./help.js";

/**
 * 이 명령이 실제로 연 그래프. 세션 기록(trace)과 최근 프로젝트 기록은 이것만 적는다:
 * 도움말처럼 그래프를 열지 않은 명령은 아무것도 남기지 않는다.
 */
let used: Store | undefined;
let skipBookkeeping = false;
const opened = (store: Store): Store => (used = store);

/** plan: 그래프를 열거나, 없으면 이 프로젝트(가장 가까운 루트, 없으면 지금 폴더)에 만든다. */
const openOrInit = (): Store => opened(Store.find(process.cwd()) ?? Store.init(projectRoot(process.cwd()) ?? process.cwd()));
/**
 * 편집(add, rm …): 프로젝트가 아직 없을 때만 새로 만든다. 프로젝트는 있는데 요청한 그래프가 없으면 멈춘다
 * (다른 그래프를 고치거나 엉뚱한 곳에 새 그래프를 만들지 않게).
 */
const openForEdit = (): Store => (Store.find(process.cwd()) || projectRoot(process.cwd()) !== null ? requireStore() : opened(Store.init(process.cwd())));

function requireStore(): Store {
  const store = Store.find(process.cwd());
  if (!store) {
    // 프로젝트 경계 안에서만 본다 (projectRoot): 하위 프로젝트에서 상위 프로젝트의 그래프로 넘어가지 않는다.
    const source = process.argv.includes("-g") || process.argv.includes("--graph") ? "-g" : "MSHR_GRAPH";
    throw new UsageError(missingGraphMessage(graphRoot(process.cwd(), graphName()), graphName(), source));
  }
  return opened(store);
}

function commandContext(
  command: string, rest: string[], values: ReturnType<typeof parseCli>["values"],
  explicitDir: string | undefined, pinGraph: boolean,
) {
  // 긴 글(노트, 질문, 요약, 실패 이유)은 --file로 넘길 수 있다. 셸 인용 문제와 권한 확인을 피한다.
  // 필요할 때 읽는다: done/fail은 대상 노드를 확인한 뒤에 읽는다.
  let fileCache: string | undefined;
  const fileText = (): string | undefined => (values.file !== undefined ? (fileCache ??= readInput(values.file).trim()) : undefined);
  const text = (): string => fileText() ?? rest.join(" ");
  const json = values.json === true;
  // 사용자 지시와 결과는 그대로 출력하고 안내 명령을 만들 때만 그래프를 붙인다.
  const workerWarnings = new Set<string>();
  const warnWorker = (message: string) => {
    if (workerWarnings.has(message)) return;
    workerWarnings.add(message);
    console.error(`msh: ${message}`);
  };
  const startWorker = (store: Store, plan: string | undefined) => spawnWorker(fileURLToPath(import.meta.url), store, plan, warnWorker);
  const out = (text: string, data: unknown) => {
    const output = workerWarnings.size && data && typeof data === "object"
      ? { ...data, workerWarnings: [...workerWarnings] } : data;
    console.log(json ? JSON.stringify(output) : text);
  };
  return { command, rest, values, json, explicitDir, pinGraph, out, opened, openOrInit, openForEdit, requireStore, startWorker, warnWorker, text, fileText };
}

export type CommandHandler = (context: ReturnType<typeof commandContext>) => number | Promise<number>;
const commands: Record<string, CommandHandler> = { ...agentCommands, ...graphCommands, ...inspectionCommands };

async function main(argv: string[]): Promise<number> {
  used = undefined;
  skipBookkeeping = false;
  const { values, positionals } = parseCli(argv);
  const [command, ...rest] = positionals;
  const explicitDir = values.dir !== undefined ? resolve(values.dir) : undefined;
  const hasInheritedGraph = Boolean(process.env.MSHR_GRAPH);
  const explicitGraph = values.graph !== undefined;
  // 명시한 것이 물려받은 것을 이긴다. -C <폴더>: 그 폴더의 프로젝트를 본다 (물려받은 MSHR_ROOT·MSHR_GRAPH는 쓰지 않는다).
  // 패널·MCP처럼 대상을 정해서 부르는 쪽은 늘 -C를 넘긴다: 멤버 세션 등에서 물려받은 환경이 그 대상을 덮지 못하게.
  if (explicitDir !== undefined) {
    enterDir(explicitDir);
    delete process.env.MSHR_ROOT;
    delete process.env.MSHR_GRAPH;
  }
  // 이름 있는 그래프: 하위 프로세스(워커, 멤버)도 같은 그래프를 보도록 환경 변수로 넘긴다. -g ""·-g main은 기본 그래프.
  if (values.graph !== undefined) {
    if (values.graph && values.graph !== "main") process.env.MSHR_GRAPH = assertValidGraphName(values.graph);
    else delete process.env.MSHR_GRAPH;
  }
  if (values.version) return console.log(VERSION), 0;
  if (!command) return console.log(HELP), 0;
  if (values.help) return console.log(helpFor(command)), 0;
  if (values.strict && command !== "plan" && !(command === "run" && values.foreground))
    throw new UsageError("--strict requires plan or run --foreground");
  if (values.timeout !== undefined && (!Number.isFinite(Number(values.timeout)) || Number(values.timeout) < 0))
    throw new UsageError("--timeout must be a non-negative number of seconds");
  if (values["dry-run"] && command !== "patch" && command !== "gc" && command !== "setup")
    throw new UsageError("--dry-run requires patch, gc or setup");
  if (values.rerun !== undefined && command !== "impact")
    throw new UsageError("--rerun requires impact");
  graphName();

  const context = commandContext(command, rest, values, explicitDir, explicitGraph || hasInheritedGraph || explicitDir !== undefined);
  const { out } = context;
  switch (command) {
    case "mcp": {
      await serveMcp(fileURLToPath(import.meta.url), VERSION);
      return 0;
    }

    case "projects": {
      const list = recentProjects();
      out(list.map((p) => `${p.path}${p.graph ? `  (-g ${p.graph})` : ""}`).join("\n") || "no projects yet", { projects: list });
      return 0;
    }

    case "last": {
      // 화면(Claude 패널)이 따라갈 대상: 이 세션에서 msh가 마지막으로 실제로 다룬 그래프, 그리고 이 폴더 프로젝트의 최근 기록.
      const session = sessionOf();
      const call = session ? (lastCall(session) ?? null) : null;
      const project = recentFor(process.cwd()) ?? null;
      out(
        [call ? `last call: msh ${call.command} in ${call.dir}${call.graph ? ` (-g ${call.graph})` : ""}` : "no msh call in this session", project ? `project: ${project.path}${project.graph ? ` (-g ${project.graph})` : ""}` : "no recent project here"].join("\n"),
        { call, project, file: session ? recordPath(session) : null },
      );
      return 0;
    }

    case "connect":
      return connect(rest[0], { replace: values.replace === true, workflow: values.workflow === true }, out);

    case "setup":
      return setup(rest, { dryRun: values["dry-run"] === true, ...(values.json ? {} : { progress: (line: string) => console.error(line) }) }, out);

    case "skills":
      return skillsCommand(rest, values, out);

    case "context":
      return contextCommand(rest, out);

    case "skill": {
      const path = skillPath(rest[0]);
      if (values.path) console.log(path);
      else process.stdout.write(readFileSync(path, "utf8"));
      return 0;
    }
  }

  if (!Object.hasOwn(commands, command)) throw new UsageError(`unknown or not yet implemented command: ${command}`);
  skipBookkeeping = values["dry-run"] === true || Object.hasOwn(inspectionCommands, command) || command === "impact";
  return commands[command]!(context);
}

/** 그래프를 다루지 않거나 화면이 스스로 읽는 명령: 세션의 마지막 호출로 적지 않는다. */
const NOT_A_CALL = new Set(["skill", "skills", "context", "help", "projects", "mcp", "__worker", "last"]);

/**
 * 에이전트 세션에서 돈 호출이면 그 세션의 마지막 호출로 실제 대상(프로젝트 루트, 그래프)을 적는다 (trace.ts).
 * 성공·실패와 상관없이 그래프를 열었으면 적는다: 실패한 run도 그 그래프를 다룬 호출이다. 열지 않았으면(도움말 등) 적지 않는다.
 */
function traceCall(): void {
  const command = commandOf(process.argv.slice(2));
  const session = sessionOf();
  if (skipBookkeeping || !session || !used || command === undefined || NOT_A_CALL.has(command) || process.env.MSHR_NO_TRACE === "1") return;
  recordCall(session, { dir: used.root, ...(used.graph ? { graph: used.graph } : {}), command });
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
    traceCall();
    // 그래프를 쓰거나 바꾸는 명령이 그래프가 있는 곳에서 끝나면 최근 프로젝트로 기록한다 (데스크톱 앱 사이드바가 쓴다).
    // 보기만 하는 명령은 기록하지 않는다: 열어 둔 화면의 자동 갱신이 다른 프로젝트를 맨 앞으로 올리지 않게.
    const command = commandOf(process.argv.slice(2));
    if (!skipBookkeeping && code === 0 && used && command !== undefined && command !== "__worker" && command !== "mcp" && !READ_ONLY.has(command)) {
      // 앱의 작업이 고치는 worktree는 그 작업의 것이라, 사용자가 연 프로젝트는 원래 폴더다.
      const work = readWork(workIdOf(used.graph) ?? "");
      recordProject(work?.folders[0] ?? used.root, Date.now(), used.graph);
    }
  },
  (err: unknown) => {
    console.error(`msh: ${err instanceof Error ? err.message : String(err)}`);
    const parseError = err instanceof Error && "code" in err && typeof err.code === "string" && err.code.startsWith("ERR_PARSE_ARGS_");
    process.exitCode = err instanceof UsageError || err instanceof MissingResult || err instanceof InvalidGraphNameError || parseError ? USAGE_EXIT : 1;
    traceCall();
  },
);
