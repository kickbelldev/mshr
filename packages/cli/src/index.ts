#!/usr/bin/env node
import { commandOf, parseCli, READ_ONLY } from "./argv.js";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claimNext,
  completeAgent,
  deriveState,
  failAgent,
  pollWait,
  runOutcome,
  readCursor,
  applyEdits,
  questionState,
  addQuestion,
  updateBudget,
  PatchError,
  nodeKind,
  Store,
  beginRun,
  currentPlan,
  validPlanId,
  workerMain,
  workerStatus,
  type NodeSpec,
  describeSignal,
  mshCommand,
  loadMembers,
  addNote,
  readNotes,
  loadAdapter,
  assertValidGraphName,
  graphName,
  InvalidGraphNameError,
  explainNode,
  renderExplanation,
  budgetUse,
  describeBudget,
  overBudget,
  buildMapData,
  transition,
  checkAssignment,
  MissingResult,
  hasCurrentLog,
  publicNodeState,
  type Claim,
  type Caller,
  currentSession,
  editTeam,
  keptRefPrefix,
  keptWorktrees,
  retryKeptWorktrees,
  gcStore,
  type GcResult,
  sharePaths,
  shellQuote,
  projectRoot,
  finishCommands,
} from "@mshr/core";
import { renderMapHtml } from "@mshr/ui";
import { stringify as stringifyYaml } from "yaml";
import { editOps } from "./edits.js";
import { missingGraphMessage, list, needId, USAGE_EXIT, UsageError } from "./input.js";
import { planCommand } from "./plan.js";
import { serveMcp } from "./mcp.js";
import { recentFor, recentProjects, recordProject } from "./recent.js";
import { lastCall, recordCall, recordPath, sessionOf } from "./trace.js";
import { connect, nextForClient } from "./clients.js";
import { CLIENT_NAMES, stripClientEnv } from "./connectors.js";
import { renderMermaid, renderStatus, renderTask, statusJson } from "./render.js";
import {
  adapterFor,
  memberAdapters,
  membersDown,
  membersUp,
  moveMember,
  orgView,
  taskText,
  throttledReconcile,
  work,
} from "./members.js";

// 플러그인용 단일 파일 번들(plugin/lib/msh.mjs)에서는 빌드 때 버전을 넣는다.
declare const __MSH_VERSION__: string | undefined;
const VERSION: string =
  typeof __MSH_VERSION__ === "string"
    ? __MSH_VERSION__
    : JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/**
 * 에이전트용 사용법(SKILL.md)과 부록(references/<name>.md). 배포된 패키지에는 skill/에 들어 있고, 저장소와 플러그인 번들(plugin/lib)은 skills/mshr/를 본다.
 */
function skillPath(part?: string): string {
  const file = part ? `references/${part}.md` : "SKILL.md";
  const candidates = [`../skill/${file}`, `../../../skills/mshr/${file}`, `../skills/mshr/${file}`].map((p) => fileURLToPath(new URL(p, import.meta.url)));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new UsageError(part ? `no skill section "${part}" (try: ${mshCommand("skill")} teams)` : "SKILL.md not found in this installation");
  return found;
}

const HELP = `msh ${VERSION}: task graph runtime for AI agents

Plan
  msh init                     create .mshr/ state directory
  msh plan [file|-] [--replace] [--strict]   validate and load a graph (YAML or JSON, default mshr.yaml)
                               --strict rejects unknown node fields
  msh -g <name> <command>      work on a named graph (several graphs side by side; or export MSHR_GRAPH=<name>)
  msh -C <dir> <command>       work on the project at <dir>, ignoring MSHR_ROOT/MSHR_GRAPH from the environment

Edit (applied atomically; only changed nodes and their descendants re-run)
  msh add <id> --run "cmd" | --agent "text" [--needs a,b] [--inputs glob]... [--outputs glob]...
               [--runner claude|codex|host|<name>] [--model fast|default|deep|<name>] [--team t] [--role r] [--review role]
               [--retries n] [--fixes node]... [--cwd dir] [--timeout sec]
               [--fingerprint exit] [--replace]
  msh rm <id>...               remove nodes
  msh dep <id> --needs a,b     set dependencies (--needs "" to clear)
  msh budget [--usd n] [--runs n] [--clear]   show or set the cap on headless agent runs (cost, count)
  msh rerun <id>... [--note s] run again, ignoring the cache; --note gives an agent node
                               feedback for the retry (e.g. why the last attempt failed)
  msh patch [file|-]           apply a JSON list of ops: add, replace, rewire, remove, rerun

Run
  msh run [--foreground] [--strict]   evaluate the graph; ready nodes run in parallel
                               --foreground --strict exits 0 on completion, 1 on failure, 3 if incomplete
  msh wait [--timeout 60]      block until the agent is needed
  msh next [id]                claim the next agent node meant for you (no pool)
  msh next --all [--client ${CLIENT_NAMES}] [--limit N]   claim ready nodes up to your free slots
                               and the call that starts it in your client (they finish with msh done themselves)
                               --subagent TYPE or --subagent fast=TYPE,deep=TYPE,default=TYPE (each tier optional)
                               T3 Code: --provider <id> selects the child provider; --workflow includes the full model selection
  msh done <id> --claim <token> [--summary s | --file f] [--output file] [--result json | --result-file f]
                               finish a node you claimed (msh next and msh work print the exact command)
  msh fail <id> --claim <token> [--reason s | --file f]
  msh done|fail <id> --takeover --plan <id> ...   finish a node yourself without its token (a failed node, or someone else's)

Org (teams own features; members are interactive agent sessions in a team, with roles)
  msh team add <name> [--owns glob]... [--runner r]   msh team rm <name>
  msh team merge <name> --into <t>   owns, nodes and members move to t (work in progress kept)
  msh assign <node> --team t [--role r] | --lead      route an agent node
  msh members up --team t --role r[,r2] [-n 1] [--agent claude|codex|"<cmd>"]
               [--term tmux|cmux|herdr|orca|./adapter.mjs]
  msh members [down [--team t] [name...]]
  msh move <member> --team t [--role r]   (after its current node, if busy)
  msh org                      teams, members, workload and signals for the lead
  msh note --role r "text"     (or --file f for long text) share a convention/decision with everyone in role r (msh notes --role r)
  msh ask --role r "question" [--as me] [--wait]   ask a member with role r in another team
  msh work --as <member> [--session id] [--team t --role r]   (inside a member session) wait for and claim your next node
                               (msh-started terminals carry their session in MSHR_SESSION; otherwise pass the --session msh work printed)
  msh task <id> [--as <member> --session id] show a node's task again (with your finish command if you hold it)
  msh release <id>...          put claimed nodes back in the queue
  msh release <id> --claim <token>  release only that assignment
  msh unlock --corrupt-worker  clear only a damaged worker.pid after confirming all workers stopped
  msh unlock                   clear stale locks and worker records; first confirm any remote worker has stopped
  msh worktrees [clean]        list worktrees kept because their unapplied work could not be saved; clean retries them
                               (only those: live members and runs are not touched)
  msh gc [--dry-run] [--kept] [--days 7]   prune old cache entries, stale run files, and orphaned git refs
                               (--kept also removes refs/mshr/kept/*, the saved unapplied work)

Setup
  msh skill [teams|clients] [--path] print the agent skill (SKILL.md) to give your agent, or its file path;
                               'teams': teams of interactive members, 'clients': handing nodes to your client's subagents
  msh connect [${CLIENT_NAMES}] [--replace]   install the client's subagent definitions and print how to hand nodes to them
  msh connect t3code --workflow [--replace]   EXPERIMENTAL: install a T3 Code workflow that drives the graph without a lead
  msh mcp                      serve msh as a local MCP server on stdio (desktop apps), with the run map as an app view
  msh projects                 projects where msh was used lately, with the graph last used there
  msh last                     what a side pane follows: the graph msh last worked on in this agent session, and this project's recent graph

Inspect
  msh status                   one-screen summary
  msh show <id> [--log]        node details / raw output
  msh why <id>                 why a node ran or used the cache last time, and whether the next run will rerun it
  msh graph                    Mermaid flowchart with node status
  msh map [--out file|-] [--open]   write the run map (graph, timeline, attempts) as one HTML page
  msh export [file]            write the current graph (after edits) as YAML

Most commands accept --json. msh <command> --help shows just that command.`;

/** msh <command> --help: HELP에서 그 명령 줄(과 이어지는 줄)만. */
function helpFor(command: string): string {
  const lines = HELP.split("\n");
  const picked: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!new RegExp(`\\bmsh ${command}\\b`).test(line)) continue;
    picked.push(line);
    while (i + 1 < lines.length && /^ {6,}\S/.test(lines[i + 1]!) && !/^\s+msh /.test(lines[i + 1]!)) picked.push(lines[++i]!);
  }
  if (picked.length === 0) return HELP;
  return [...picked, "", "  global: -g <name> (named graph, or MSHR_GRAPH), -C <dir> (project folder), --json, --help"].join("\n");
}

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
    throw new UsageError(missingGraphMessage(projectRoot(process.cwd()), graphName(), source));
  }
  return opened(store);
}

/** msh gc의 사람용 출력. */
function gcText(r: GcResult, store: Store, opts: { kept: boolean; days?: string; dir?: string; pinGraph: boolean }): string {
  const parts: [number, string, string][] = [
    [r.cacheRemoved.length, "cache entry", "cache entries"],
    [r.runDirsRemoved.length, "run folder of a removed node", "run folders of removed nodes"],
    [r.claimFilesRemoved.length, "file of an earlier claim", "files of earlier claims"],
    [r.tmpFilesRemoved.length, "temp file", "temp files"],
    [r.cleanRefsRemoved.length, "orphaned refs/mshr/clean ref", "orphaned refs/mshr/clean refs"],
    [r.planRefsRemoved.length, "orphaned refs/mshr/plans ref", "orphaned refs/mshr/plans refs"],
    [r.keptRefsRemoved.length, "refs/mshr/kept ref", "refs/mshr/kept refs"],
  ];
  const graphArg = opts.pinGraph ? (store.graph ?? "main") : store.graph;
  const baseCmd = opts.dir ? mshCommand("gc", store.graph ?? "main", opts.dir) : mshCommand("gc", graphArg);
  const gitCmd = opts.dir ? `git -C ${shellQuote(opts.dir)}` : "git";
  const daysFlag = opts.days !== undefined ? ` --days ${shellQuote(opts.days)}` : "";
  const found = parts.filter(([n]) => n > 0).map(([n, one, many]) => `  ${n} ${n === 1 ? one : many}`);
  const lines = found.length === 0 ? ["nothing to clean"] : [r.dryRun ? "would remove:" : "removed:", ...found];
  if (r.dryRun && found.length > 0) lines.push(`run ${baseCmd}${daysFlag}${opts.kept ? " --kept" : ""} without --dry-run to remove them`);
  if (r.keptRefs.length > 0 && !opts.kept) {
    lines.push(`kept refs: ${r.keptRefs.length} preserved (inspect with \`${gitCmd} for-each-ref ${keptRefPrefix(store.root)}\`, or run \`${baseCmd}${daysFlag} --kept\` to delete)`);
  }
  return lines.join("\n");
}

function spawnWorker(store: Store, plan: string | undefined, warn: (message: string) => void): void {
  if (!plan) return;
  const worker = workerStatus(store);
  if ("warning" in worker) warn(`worker not started: ${worker.warning}`);
  if (worker.kind !== "free") return;
  const cli = fileURLToPath(import.meta.url);
  spawn(process.execPath, [cli, "__worker", plan], { cwd: store.root, env: stripClientEnv(), detached: true, stdio: "ignore" }).unref();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
    process.chdir(explicitDir);
    delete process.env.MSHR_ROOT;
    delete process.env.MSHR_GRAPH;
  }
  // 이름 있는 그래프: 하위 프로세스(워커, 멤버)도 같은 그래프를 보도록 환경 변수로 넘긴다. -g ""·-g main은 기본 그래프.
  if (values.graph !== undefined) {
    if (values.graph && values.graph !== "main") process.env.MSHR_GRAPH = assertValidGraphName(values.graph);
    else delete process.env.MSHR_GRAPH;
  }
  // 긴 글(노트, 질문, 요약, 실패 이유)은 --file로 넘길 수 있다. 셸 인용 문제와 권한 확인을 피한다.
  // 필요할 때 읽는다: done/fail은 대상 노드를 확인한 뒤에 읽는다.
  let fileCache: string | undefined;
  const fileText = (): string | undefined => (values.file !== undefined ? (fileCache ??= readFileSync(values.file, "utf8").trim()) : undefined);
  const text = (): string => fileText() ?? rest.join(" ");
  const json = values.json === true;
  // 사용자 지시와 결과는 그대로 출력하고 안내 명령을 만들 때만 그래프를 붙인다.
  const workerWarnings = new Set<string>();
  const warnWorker = (message: string) => {
    if (workerWarnings.has(message)) return;
    workerWarnings.add(message);
    console.error(`msh: ${message}`);
  };
  const startWorker = (store: Store, plan: string | undefined) => spawnWorker(store, plan, warnWorker);
  const out = (text: string, data: unknown) => {
    const output = workerWarnings.size && data && typeof data === "object"
      ? { ...data, workerWarnings: [...workerWarnings] } : data;
    console.log(json ? JSON.stringify(output) : text);
  };

  if (values.version) return console.log(VERSION), 0;
  if (!command) return console.log(HELP), 0;
  if (values.help) return console.log(helpFor(command)), 0;
  if (values.strict && command !== "plan" && !(command === "run" && values.foreground))
    throw new UsageError("--strict requires plan or run --foreground");
  if (values.timeout !== undefined && (!Number.isFinite(Number(values.timeout)) || Number(values.timeout) < 0))
    throw new UsageError("--timeout must be a non-negative number of seconds");
  graphName();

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

    case "skill": {
      const path = skillPath(rest[0]);
      if (values.path) console.log(path);
      else process.stdout.write(readFileSync(path, "utf8"));
      return 0;
    }

    case "init": {
      const store = opened(Store.init(process.cwd()));
      out(`initialized ${store.dir}`, { ok: true, dir: store.dir });
      return 0;
    }

    case "plan":
      return planCommand(rest[0] ?? "mshr.yaml", values.replace === true, json, openOrInit, out, values.strict);

    case "run": {
      const store = requireStore();
      const run = beginRun(store);
      if (!run) throw new UsageError(`no graph. run \`${mshCommand("plan")} <file>\` first`);
      const { planId: plan, wasRunning } = run;
      if (values.foreground) {
        await workerMain(store, {}, plan);
        const events = store.events();
        const state = deriveState(events);
        if (values.strict) {
          const outcome = runOutcome(state);
          out(renderStatus(state, events), { ...statusJson(state), outcome });
          return outcome === "done" ? 0 : outcome === "failed" ? 1 : 3;
        }
        out(renderStatus(state, events), statusJson(state));
      } else {
        startWorker(store, plan);
        out(`${wasRunning ? "re-evaluating with the current files" : "started"}. next: ${mshCommand("wait")}`, { ok: true });
      }
      return 0;
    }

    case "__worker": {
      if (rest.length !== 1 || !validPlanId(rest[0]!)) throw new UsageError("__worker needs a valid plan ID");
      const store = requireStore();
      const ads = await memberAdapters(store);
      await workerMain(store, { onTick: () => throttledReconcile(store, ads) }, rest[0]);
      return 0;
    }

    case "work": {
      const store = requireStore();
      if (!values.as) throw new UsageError(`usage: ${mshCommand("work")} --as <member> [--session id] [--team t --role r]`);
      const r = await work(store, callerOf(values.as, values.session)!, { team: values.team, roles: values.role ? list(values.role) : undefined }, Number(values.timeout ?? 120));
      out(r.text, r.data);
      return 0;
    }

    case "task": {
      // 멤버 터미널에서는 --as를 생략해도 그 멤버 세션으로 본다 (리드로 보지 않는다).
      const r = taskText(requireStore(), needId(rest), callerOf(values.as, values.session));
      out(r.text, r.data);
      return 0;
    }

    case "release": {
      const store = requireStore();
      if (rest.length === 0) needId(rest);
      const claim = values.claim;
      if (claim !== undefined && (!claim || rest.length !== 1)) throw new UsageError("release --claim needs one node id and a nonempty token");
      const target = claim === undefined ? { ids: rest } : { claims: [{ id: rest[0]!, claim }] };
      const events = transition(store, { type: "revoke", ...target, reason: "msh release" });
      const released = events.flatMap((e) => (e.type === "release" ? e.ids : []));
      out(released.length > 0 ? `released ${released.join(", ")}` : "nothing to release (no matching claim)", { ok: true, released });
      return 0;
    }

    case "worktrees": {
      // 남긴 worktree만 다룬다: 살아 있는 멤버 세션과 실행 중인 노드는 건드리지 않는다.
      const store = requireStore();
      const graph = deriveState(store.events()).graph;
      if (rest[0] === "clean") {
        const { cleaned, still } = retryKeptWorktrees(store, graph ? sharePaths(graph) : []);
        const lines = [`cleaned ${cleaned.length} kept worktree(s)${cleaned.length ? `: ${cleaned.map((k) => k.path).join(", ")}` : ""}`, ...still];
        out(lines.join("\n"), { ok: still.length === 0, cleaned: cleaned.map((k) => k.path), still });
        return still.length === 0 ? 0 : 1;
      }
      const kept = keptWorktrees(store);
      out(kept.length === 0 ? "no kept worktrees" : kept.map((k) => `${k.path}  (${k.owner}): ${k.error}`).join("\n") + `\nretry: ${mshCommand("worktrees clean")}`, { kept });
      return 0;
    }

    case "gc": {
      if (values["dry-run"]) skipBookkeeping = true;
      const store = requireStore();
      let days: number | undefined;
      if (values.days !== undefined) {
        days = Number(values.days);
        if (values.days.trim() === "" || !Number.isFinite(days) || days < 0) throw new UsageError("--days must be a non-negative number");
      }
      const r = gcStore(store, { dryRun: values["dry-run"] === true, kept: values.kept === true, ...(days !== undefined ? { days } : {}) });
      out(gcText(r, store, { kept: values.kept === true, days: values.days, dir: explicitDir, pinGraph: explicitGraph || hasInheritedGraph || explicitDir !== undefined }), r);
      return 0;
    }

    case "unlock": {
      const who = requireStore().unlock(values["corrupt-worker"]);
      out(who ? `removed stale ownership record (${who})` : "no graph lock", { ok: true, removed: who ?? null });
      return 0;
    }

    case "members": {
      const store = requireStore();
      const sub = rest[0] ?? "list";
      let r;
      if (sub === "up") {
        if (!values.team || !values.role) {
          throw new UsageError(`usage: ${mshCommand("members")} up --team <t> --role <r[,r2]> [-n 1] [--agent claude] [--term tmux]`);
        }
        const plan = currentPlan(store.events())?.id;
        r = await membersUp(store, {
          team: values.team,
          roles: list(values.role),
          count: Number(values.count ?? 1),
          agent: values.agent ?? "claude",
          term: values.term ?? "tmux",
          group: values.group ?? defaultGroup(store.root),
        });
        startWorker(store, plan);
      } else if (sub === "down") {
        r = await membersDown(store, { team: values.team, names: rest.slice(1) });
      } else {
        throttledReconcile(store, await memberAdapters(store));
        r = orgView(store);
      }
      out(r.text, r.data);
      return 0;
    }

    case "note": {
      const store = requireStore();
      if (!values.role || !text()) throw new UsageError(`usage: ${mshCommand("note")} --role <r> "text"|--file f [--as me]`);
      addNote(store, values.role, text(), values.as ?? "lead");
      out(`noted for role ${values.role}`, { ok: true });
      return 0;
    }

    case "notes": {
      const store = requireStore();
      if (!values.role) throw new UsageError(`usage: ${mshCommand("notes")} --role <r>`);
      const text = readNotes(store, values.role, 100_000);
      out(text || `no notes for role ${values.role}`, { role: values.role, notes: text });
      return 0;
    }

    case "ask": {
      const store = requireStore();
      if (!values.role || !text()) throw new UsageError(`usage: ${mshCommand("ask")} --role <r> "question"|--file f [--as me] [--wait]`);
      const question = addQuestion(store, values.role, text(), callerOf(values.as, values.session), values.wait);
      if (!question) throw new UsageError("no graph");
      const { id, planId: plan } = question;
      startWorker(store, plan);
      if (!values.wait) {
        out(`asked ${id}. the answer is sent to you and added to the ${values.role} notes. check: ${mshCommand("show")} ${id}`, { id });
        return 0;
      }
      const deadline = Date.now() + Number(values.timeout ?? 600) * 1000;
      for (;;) {
        const ns = questionState(store, question);
        if (ns.kind === "replanned") throw new UsageError(`the plan was replaced while waiting for ${id}`);
        if (ns.kind === "removed") throw new UsageError(`question ${id} was removed or replaced while waiting`);
        if (ns.answered) {
          out(`${id} ${ns.status}:\n${ns.summary ?? ""}`, { id, status: ns.status, answer: ns.summary });
          return 0;
        }
        if (Date.now() >= deadline) {
          out(`no answer yet for ${id}. check later: ${mshCommand("show")} ${id}`, { id, status: ns?.status });
          return 0;
        }
        await sleep(1000);
      }
    }

    case "org": {
      const store = requireStore();
      throttledReconcile(store, await memberAdapters(store));
      const r = orgView(store);
      out(r.text, r.data);
      return 0;
    }

    case "move": {
      const store = requireStore();
      if (!values.team) throw new UsageError(`usage: ${mshCommand("move")} <member> --team <t> [--role r]`);
      const r = moveMember(store, needId(rest), values.team, values.role ? list(values.role) : undefined);
      out(r.text, r.data);
      return 0;
    }

    case "wait": {
      const store = requireStore();
      const timeoutMs = Number(values.timeout ?? 60) * 1000;
      // 지난번 wait가 반환한 뒤에 생긴 실패부터 알린다 (wait 사이에 난 실패도 놓치지 않게).
      const start = readCursor(store);
      const deadline = Date.now() + timeoutMs;
      const ads = await memberAdapters(store);
      for (;;) {
        throttledReconcile(store, ads);
        const result = pollWait(store, start, deadline, warnWorker);
        if (result) {
          const { reason, failedRequired, signals, events, state } = result;
          const sig = signals.map((s) => `! ${describeSignal(s)}`).join("\n");
          out(`${reasonText(reason)}${sig ? `\n${sig}` : ""}\n${renderStatus(state, events)}`, { reason, failedRequired, signals, ...statusJson(state) });
          return 0;
        }
        await sleep(200);
      }
    }

    case "add":
    case "assign":
    case "team":
    case "rm":
    case "dep":
    case "rerun":
    case "patch": {
      const store = openForEdit();
      const ops = editOps(command, rest, values);
      if (command === "team" && (rest[0] === "merge" || rest[0] === "rm")) {
        let change;
        try {
          change = editTeam(store, rest[1]!, rest[0] === "merge" ? { into: values.into! } : "remove");
        } catch (err) {
          if (!(err instanceof PatchError)) throw err;
          if (json) console.log(JSON.stringify({ ok: false, errors: err.errors }));
          else for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
          return 1;
        }
        const { merged, resume } = change;
        if (resume !== undefined) startWorker(store, resume);
        if (!merged) {
          out(`removed team ${rest[1]}`, { ok: true });
          return 0;
        }
        out(`merged team ${rest[1]} into ${values.into}: ${merged.nodes} node(s)${merged.moved.length ? `, members ${merged.moved.join(", ")}` : ""} moved (work in progress kept)`, {
          ok: true,
          nodes: merged.nodes,
          members: merged.moved,
        });
        return 0;
      }
      let edit;
      try {
        edit = applyEdits(store, ops);
      } catch (err) {
        if (!(err instanceof PatchError)) throw err;
        if (json) console.log(JSON.stringify({ ok: false, errors: err.errors }));
        else for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
        return 1;
      }
      // 맡아 둔 노드가 위쪽 변경으로 풀렸으면 알린다 (리드에게는 출력으로, 멤버에게는 터미널로).
      const { result, released, resume, source } = edit;
      for (const [id, by, session] of released) await tellReleased(store, id, by, session);
      const releasedText =
        released.length > 0 ? ` claims released (upstream changed): ${released.map(([id, by]) => `${id}${by ? ` [${by}]` : ""}`).join(", ")}; take them again when ready.` : "";
      const started = resume !== undefined;
      if (started) startWorker(store, resume);
      const reset = result.reset.length > 0 ? ` will re-evaluate: ${result.reset.join(", ")}.` : "";
      const removed = result.removed.length > 0 ? ` removed: ${result.removed.join(", ")}.` : "";
      const src = source !== "-" ? source : undefined;
      // rerun은 그래프를 바꾸지 않으니 파일 저장을 권하지 않는다.
      const changesGraph = ops.some((op) => op.op !== "rerun");
      const save = src && changesGraph ? ` (${src} no longer matches; save with: ${mshCommand("export")} ${src})` : "";
      out(`applied ${ops.length} op(s).${reset}${removed}${releasedText}${save} next: ${mshCommand(started ? "wait" : "run")}`, {
        ok: true,
        reset: result.reset,
        removed: result.removed,
      });
      return 0;
    }

    case "export": {
      // 편집 명령(add/dep/rm/patch)으로 바뀐 그래프를 파일로 되돌린다. 리뷰가 펼친 노드는 빼고 review 필드로 남긴다.
      const store = requireStore();
      const graph = deriveState(store.events()).graph;
      if (!graph) throw new UsageError("no graph");
      const nodes = Object.fromEntries(Object.entries(graph.nodes).filter(([, n]) => n.reviewOf === undefined));
      const { templates: _templates, planned: _planned, ...clean } = graph;
      const exported = { ...clean, nodes };
      const yamlText = stringifyYaml(exported);
      if (rest[0]) {
        writeFileSync(rest[0], yamlText);
        out(`wrote ${rest[0]}`, { ok: true, file: rest[0] });
      } else process.stdout.write(json ? JSON.stringify(exported) + "\n" : yamlText);
      return 0;
    }

    case "graph": {
      const state = deriveState(requireStore().events());
      out(renderMermaid(state), { graph: state.graph });
      return 0;
    }

    case "next": {
      const store = requireStore();
      if (values.all) return nextForClient(store, {
        client: values.client, limit: values.limit, subagent: values.subagent, provider: values.provider, workflow: values.workflow === true,
      }, out);
      if (values.provider !== undefined) throw new UsageError("--provider requires next --all");
      if (values.workflow) throw new UsageError("--workflow requires next --all --client t3code");
      if (values.limit !== undefined) throw new UsageError("--limit requires next --all");
      if (values.subagent !== undefined) throw new UsageError("--subagent requires next --all");
      const task = claimNext(store, { only: rest[0] });
      if (!task) {
        out("no agent node is ready", { task: null });
        return 0;
      }
      out(renderTask(task), { task, commands: finishCommands(task) });
      return 0;
    }

    case "done": {
      const store = requireStore();
      const id = needId(rest);
      const events = store.events();
      const before = deriveState(events);
      // 대상과 배정을 먼저 확인한다. 아니면 --file, --result-file을 읽지 않고 끝낸다.
      const claim = claimOf(before, id, values.claim, values.takeover, values.plan, "done");
      const summary = fileText() ?? values.summary;
      let result: unknown;
      const raw = values["result-file"] !== undefined ? readFileSync(values["result-file"], "utf8") : values.result;
      if (raw !== undefined) {
        try {
          result = JSON.parse(raw);
        } catch (e) {
          throw new UsageError(`--result is not valid JSON: ${(e as Error).message}`);
        }
      }
      // 쥔 멤버의 worktree 반영은 core가 배정의 일부로 한다 (검증 → 반영 예정 → 반영 → 체크포인트 → 완료).
      const r = completeAgent(store, id, { ...claim, summary, outputFile: values.output, ...(result !== undefined ? { result } : {}) });
      startWorker(store, currentPlan(events)?.id);
      if (r.failed) {
        out(`${id} failed: ${r.failed}`, { ok: false, reason: r.failed });
        return 1;
      }
      await deliverAnswer(store, before.graph?.nodes[id], id, summary ?? "done");
      out(`${id} done. next: ${mshCommand("wait")}`, { ok: true });
      return 0;
    }

    case "fail": {
      const store = requireStore();
      const id = needId(rest);
      const events = store.events();
      const claim = claimOf(deriveState(events), id, values.claim, values.takeover, values.plan, "fail");
      failAgent(store, id, { ...claim, reason: fileText() ?? values.reason });
      startWorker(store, currentPlan(events)?.id);
      out(`${id} failed`, { ok: true });
      return 0;
    }

    case "status": {
      const events = requireStore().events();
      const state = deriveState(events);
      out(renderStatus(state, events), statusJson(state));
      return 0;
    }

    case "map": {
      const store = requireStore();
      const data = buildMapData(store.events(), store.graph);
      if (!data) throw new UsageError(`no graph: ${mshCommand("plan")} first`);
      if (json && !values.out) {
        console.log(JSON.stringify(data));
        return 0;
      }
      const html = renderMapHtml(data);
      if (values.out === "-") {
        process.stdout.write(html);
        return 0;
      }
      const file = resolve(values.out ?? join(store.dir, "map.html"));
      writeFileSync(file, html);
      if (values.open) openFile(file);
      out(`wrote ${relative(process.cwd(), file) || file}${values.open ? "" : ` (open it in a browser, or ${mshCommand("map --open")})`}`, { ok: true, file });
      return 0;
    }

    case "budget": {
      const store = requireStore();
      const before = deriveState(store.events());
      if (!before.graph) throw new UsageError(`no graph: ${mshCommand("plan")} first`);
      if (values.usd !== undefined || values.runs !== undefined || values.clear) {
        const num = (v: string | undefined, name: string) => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!(n > 0)) throw new UsageError(`--${name} must be a positive number`);
          return n;
        };
        const usd = num(values.usd, "usd");
        const runs = num(values.runs, "runs");
        const budget = values.clear ? null : { ...(usd !== undefined ? { usd } : {}), ...(runs !== undefined ? { agentRuns: runs } : {}) };
        const resume = updateBudget(store, budget);
        if (resume !== undefined) startWorker(store, resume);
      }
      const after = deriveState(store.events());
      const use = budgetUse(store.events());
      const over = overBudget(after.graph?.budget, use);
      out(`budget: ${describeBudget(after.graph?.budget, use)}${over ? `\nreached: ${over}. new agent runs are on hold until you raise it (${mshCommand("budget")} --usd n / --runs n)` : ""}`, {
        budget: after.graph?.budget ?? null,
        spent: use,
        reached: over,
      });
      return 0;
    }

    case "why": {
      const store = requireStore();
      const id = needId(rest);
      const state = deriveState(store.events());
      if (!state.graph?.nodes[id]) throw new UsageError(`unknown node: ${id}`);
      const e = explainNode(store, state, id);
      out(renderExplanation(e), e);
      return 0;
    }

    case "show": {
      const store = requireStore();
      const id = needId(rest);
      const state = deriveState(store.events());
      const node = state.graph?.nodes[id];
      const ns = state.nodes.get(id);
      if (!node || !ns) throw new UsageError(`unknown node: ${id}`);
      if (values.log) {
        let log = "";
        try {
          if (hasCurrentLog(ns)) log = readFileSync(store.logPath(id), "utf8");
        } catch {
          // 아직 로그 없음
        }
        if (json) console.log(JSON.stringify({ id, log }));
        else process.stdout.write(log);
        return 0;
      }
      const lines = [
        `${id} (${nodeKind(node)}): ${ns.status}`,
        node.run !== undefined ? `run: ${node.run}` : `agent: ${node.agent}`,
        `needs: ${(node.needs ?? []).join(", ") || "-"}`,
        ...(ns.summary ? ["summary:", ...ns.summary.split("\n").map((l) => `  ${l}`)] : []),
        `full output: ${mshCommand("show")} ${id} --log`,
      ];
      out(lines.join("\n"), { id, node, state: publicNodeState(ns) });
      return 0;
    }

    default:
      throw new UsageError(`unknown or not yet implemented command: ${command}`);
  }
}

/**
 * 명령을 부른 멤버 세션: 이름(--as, 없으면 MSHR_MEMBER)과 세션 id(--session, 없으면 그 멤버 터미널의 MSHR_SESSION).
 * 둘 다 없으면 리드다. 세션 id의 해석은 core가 한다.
 */
function callerOf(as: string | undefined, session: string | undefined): Caller | undefined {
  const name = as ?? process.env.MSHR_MEMBER;
  if (name === undefined) return undefined;
  const sid = session ?? (process.env.MSHR_MEMBER === name ? process.env.MSHR_SESSION : undefined);
  return { name, ...(sid ? { session: sid } : {}) };
}

/** msh ask로 만든 질문 노드가 끝나면 물어본 멤버의 터미널에 답을 넣어 준다. */
async function deliverAnswer(store: Store, node: NodeSpec | undefined, id: string, answer: string): Promise<void> {
  if (!node?.askedBy) return;
  // 물어본 그 세션에만 보낸다 (같은 이름의 새 세션은 그 질문을 모른다).
  const m = currentSession(loadMembers(store), { name: node.askedBy, session: node.askedSession });
  if (!m?.term || !m.target) return;
  try {
    const adapter = await adapterFor(m.term);
    adapter.send(m.target, `[msh] Answer to your question ${id}: ${answer.replace(/\s+/g, " ").slice(0, 600)}`);
  } catch {
    // 전달 실패: msh show로 볼 수 있다
  }
}

/** 멤버가 맡은 노드가 풀렸다: 하던 일을 멈추고 다시 받으라고 알린다. */
async function tellReleased(store: Store, id: string, by: string | undefined, session: string | undefined): Promise<void> {
  if (!by) return;
  // 배정을 쥐었던 그 세션의 터미널에만 알린다.
  const m = currentSession(loadMembers(store), { name: by, session });
  if (!m?.term || !m.target) return;
  try {
    (await adapterFor(m.term)).send(m.target, `[msh] Your task ${id} was reset because something it depends on changed. Stop working on it and run: ${mshCommand("work")} --as ${by}`);
  } catch {
    // 전달 실패: 멤버가 done 할 때 거절된다
  }
}

/**
 * done/fail의 배정: --claim의 token, 또는 --takeover(리드가 지금 맡아서 끝낸다).
 * 노드가 없거나 agent 노드가 아니면 여기서 끝낸다 (파일을 읽기 전에).
 */
function claimOf(state: ReturnType<typeof deriveState>, id: string, claim: string | undefined, take: boolean | undefined, planId: string | undefined, verb: "done" | "fail"): Claim {
  if (state.graph?.nodes[id]?.agent === undefined || !state.nodes.has(id)) throw new UsageError(`not an agent node: ${id}`);
  if (claim !== undefined && take) throw new UsageError("give either --claim or --takeover, not both");
  // 파일을 읽기 전에 배정부터 본다 (지난 배정이면 Refusal). core가 잠금 안에서 한 번 더 확인한다.
  if (claim !== undefined || take) {
    if (take && (!planId || !validPlanId(planId))) {
      throw new UsageError(`--takeover requires --plan <id> from the task you reviewed. Check ${mshCommand("task")} ${id} before taking it over.`);
    }
    if (!take && planId !== undefined) throw new UsageError("--plan is only used with --takeover");
    const assignment: Claim = claim !== undefined ? { claim } : { takeover: true, planId: planId! };
    checkAssignment(state, id, assignment, verb);
    return assignment;
  }
  const ns = state.nodes.get(id)!;
  throw new UsageError(
    `${mshCommand("done")}/fail needs the claim token of your assignment: --claim <token> (${mshCommand("next")} and ${mshCommand("work")} print the exact command). ` +
      `To finish ${id} yourself (it is ${ns.status}${ns.claimedBy ? `, held by ${ns.claimedBy}` : ""}), review ${mshCommand("task")} ${id} and use --takeover --plan <id>.`,
  );
}

function reasonText(reason: string): string {
  switch (reason) {
    case "agent":
      return `agent node ready. next: ${mshCommand("next")}`;
    case "failed":
      return `a node failed. inspect: ${mshCommand("show")} <id> --log`;
    case "done":
      return "all nodes finished";
    case "idle":
      return "nothing is running and nothing can start";
    case "org":
      return `the team setup needs a decision (see signals). check: ${mshCommand("org")}`;
    case "budget":
      return `the budget is used up; new agent runs are on hold. raise it (${mshCommand("budget")} --usd n / --runs n) or stop`;
    default:
      return `still running (timeout). next: ${mshCommand("wait")}`;
  }
}

/** 그래프를 다루지 않거나 화면이 스스로 읽는 명령: 세션의 마지막 호출로 적지 않는다. */
const NOT_A_CALL = new Set(["skill", "help", "projects", "mcp", "__worker", "last"]);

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
      recordProject(used.root, Date.now(), used.graph);
    }
  },
  (err: unknown) => {
    console.error(`msh: ${err instanceof Error ? err.message : String(err)}`);
    const parseError = err instanceof Error && "code" in err && typeof err.code === "string" && err.code.startsWith("ERR_PARSE_ARGS_");
    process.exitCode = err instanceof UsageError || err instanceof MissingResult || err instanceof InvalidGraphNameError || parseError ? USAGE_EXIT : 1;
    traceCall();
  },
);

/** 기본 앱으로 파일을 연다 (실패해도 경로는 이미 알렸다). */
function openFile(file: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  try {
    spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } catch {
    // 열 수 없는 환경
  }
}

/** 터미널 그룹 이름: 프로젝트마다 따로 (tmux 세션 이름에 못 쓰는 . 과 : 는 바꾼다). */
function defaultGroup(root: string): string {
  const base = root.split(/[\\/]/).filter(Boolean).pop() ?? "project";
  return `mshr-${base.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}
