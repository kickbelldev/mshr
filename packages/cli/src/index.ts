#!/usr/bin/env node
import { commandOf, parseCli, READ_ONLY } from "./argv.js";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claimNext,
  completeAgent,
  deriveState,
  failAgent,
  hasStarted,
  launchable,
  patchGraph,
  PatchError,
  nodeKind,
  Store,
  validateGraph,
  workerMain,
  workerPid,
  type GraphSpec,
  type NodeSpec,
  type PatchOp,
  describeSignal,
  mshCommand,
  loadMembers,
  membersActive,
  expandReviews,
  expandTemplates,
  planWarnings,
  addNote,
  readNotes,
  loadAdapter,
  graphName,
  explainNode,
  renderExplanation,
  budgetUse,
  describeBudget,
  overBudget,
  buildMapData,
  transition,
  held,
  finishable,
  publicNodeState,
  decide,
  type Claim,
  type Caller,
  currentSession,
  mergeTeams,
  removeTeam,
  keptWorktrees,
  retryKeptWorktrees,
  sharePaths,
  projectRoot,
} from "@mshr/core";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { renderMapHtml } from "./map.js";
import { serveMcp } from "./mcp.js";
import { recentFor, recentProjects, recordProject } from "./recent.js";
import { lastCall, recordCall, recordPath, sessionOf } from "./trace.js";
import { finishCommands, renderMermaid, renderStatus, renderTask, statusJson, waitReason } from "./render.js";
import {
  adapterFor,
  memberAdapters,
  membersDown,
  membersUp,
  moveMember,
  newSignals,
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
  msh plan [file|-] [--replace]   validate and load a graph (YAML or JSON, default mshr.yaml)
  msh -g <name> <command>      work on a named graph (several graphs side by side; or export MSHR_GRAPH=<name>)
  msh -C <dir> <command>       work on the project at <dir>, ignoring MSHR_ROOT/MSHR_GRAPH from the environment

Edit (applied atomically; only changed nodes and their descendants re-run)
  msh add <id> --run "cmd" | --agent "text" [--needs a,b] [--inputs glob]... [--outputs glob]...
               [--runner claude|codex|host|<name>] [--team t] [--role r] [--review role]
               [--retries n] [--fixes node]... [--cwd dir] [--timeout sec]
               [--fingerprint exit] [--replace]
  msh rm <id>...               remove nodes
  msh dep <id> --needs a,b     set dependencies (--needs "" to clear)
  msh budget [--usd n] [--runs n] [--clear]   show or set the cap on headless agent runs (cost, count)
  msh rerun <id>... [--note s] run again, ignoring the cache; --note gives an agent node
                               feedback for the retry (e.g. why the last attempt failed)
  msh patch [file|-]           apply a JSON list of ops: add, replace, rewire, remove, rerun

Run
  msh run [--foreground]       evaluate the graph; ready nodes run in parallel
  msh wait [--timeout 60]      block until the agent is needed
  msh next [id]                claim the next agent node meant for you (no pool)
  msh done <id> --claim <token> [--summary s | --file f] [--output file]
                               finish a node you claimed (msh next and msh work print the exact command)
  msh fail <id> --claim <token> [--reason s | --file f]
  msh done|fail <id> --takeover ...   finish a node yourself without its token (a failed node, or someone else's)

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
  msh unlock                   remove a graph lock left by an msh process that is gone
  msh worktrees [clean]        list worktrees kept because their unapplied work could not be saved; clean retries them
                               (only those: live members and runs are not touched)

Setup
  msh skill [teams] [--path]   print the agent skill (SKILL.md) to give your agent, or its file path;
                               'teams' prints the guide for teams of interactive members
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

class UsageError extends Error {}

function readInput(file: string): string {
  return readFileSync(file === "-" ? 0 : file, "utf8");
}

/** YAML 1.2는 JSON을 포함하므로 둘 다 같은 파서로 읽는다. */
function loadGraph(file: string): GraphSpec {
  const text = readInput(file);
  try {
    return parseYaml(text) as GraphSpec;
  } catch (e) {
    // [research-{tool}]처럼 [] 안의 {이름}은 YAML이 맵으로 읽는다. 흔한 실수라 고칠 방법을 붙인다.
    const msg = (e as Error).message;
    if (/\[[^\]\n]*\{\w+\}/.test(text) && /flow|Missing ,/i.test(msg)) {
      throw new UsageError(`${msg}\nhint: inside [ ] quote ids that contain {name}, e.g. needs: ["research-{tool}"]`);
    }
    throw e;
  }
}

const list = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * 이 명령이 실제로 연 그래프. 세션 기록(trace)과 최근 프로젝트 기록은 이것만 적는다:
 * 도움말처럼 그래프를 열지 않은 명령은 아무것도 남기지 않는다.
 */
let used: Store | undefined;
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
    const root = projectRoot(process.cwd());
    if (root !== null) {
      const names = Store.graphs(root);
      if (graphName() && Store.has(root)) {
        throw new UsageError(
          `named graph "${graphName()}" (from ${process.argv.includes("-g") || process.argv.includes("--graph") ? "-g" : "MSHR_GRAPH"}) not found in ${root}; ` +
            `this project has ${names.length ? `the default graph and ${names.join(", ")}` : "only the default graph"} (unset MSHR_GRAPH, or msh plan <file> -g <name>)`,
        );
      }
      throw new UsageError(
        `no ${graphName() ? `graph ${graphName()}` : "default graph"} in ${root}${names.length ? `. named graphs: ${names.join(", ")} (use msh -g <name> ...)` : ". run `msh plan <file>` first"}`,
      );
    }
    throw new UsageError(`no .mshr/ found. run \`${mshCommand("plan")} <file>\` first`);
  }
  return opened(store);
}

function startWorker(store: Store): void {
  if (workerPid(store) !== null) return;
  const cli = fileURLToPath(import.meta.url);
  spawn(process.execPath, [cli, "__worker"], { cwd: store.root, detached: true, stdio: "ignore" }).unref();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseCli(argv);
  const [command, ...rest] = positionals;
  // 명시한 것이 물려받은 것을 이긴다. -C <폴더>: 그 폴더의 프로젝트를 본다 (물려받은 MSHR_ROOT·MSHR_GRAPH는 쓰지 않는다).
  // 패널·MCP처럼 대상을 정해서 부르는 쪽은 늘 -C를 넘긴다: 멤버 세션 등에서 물려받은 환경이 그 대상을 덮지 못하게.
  if (values.dir !== undefined) {
    process.chdir(resolve(values.dir));
    delete process.env.MSHR_ROOT;
    delete process.env.MSHR_GRAPH;
  }
  // 이름 있는 그래프: 하위 프로세스(워커, 멤버)도 같은 그래프를 보도록 환경 변수로 넘긴다. -g ""·-g main은 기본 그래프.
  if (values.graph !== undefined) {
    if (values.graph && values.graph !== "main") process.env.MSHR_GRAPH = values.graph;
    else delete process.env.MSHR_GRAPH;
  }
  // 긴 글(노트, 질문, 요약, 실패 이유)은 --file로 넘길 수 있다. 셸 인용 문제와 권한 확인을 피한다.
  // 필요할 때 읽는다: done/fail은 대상 노드를 확인한 뒤에 읽는다.
  let fileCache: string | undefined;
  const fileText = (): string | undefined => (values.file !== undefined ? (fileCache ??= readFileSync(values.file, "utf8").trim()) : undefined);
  const text = (): string => fileText() ?? rest.join(" ");
  const json = values.json === true;
  // 사용자 지시와 결과는 그대로 출력하고 안내 명령을 만들 때만 그래프를 붙인다.
  const out = (text: string, data: unknown) => console.log(json ? JSON.stringify(data) : text);

  if (values.version) return console.log(VERSION), 0;
  if (!command) return console.log(HELP), 0;
  if (values.help) return console.log(helpFor(command)), 0;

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

    case "plan": {
      const file = rest[0] ?? "mshr.yaml";
      const expanded = expandTemplates(loadGraph(file));
      const graph = expandReviews(expanded.graph);
      const errors = expanded.errors.length > 0 ? expanded.errors : validateGraph(graph);
      if (errors.length > 0) {
        if (json) console.log(JSON.stringify({ ok: false, errors }));
        else for (const e of errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
        return 1;
      }
      const store = openOrInit();
      if (workerPid(store) !== null) {
        throw new UsageError(`a run is in progress; use ${mshCommand("add")}/rm/dep/patch to change the graph, or wait for it to finish`);
      }
      // 다른 파일에서 온 그래프를 말없이 덮어쓰지 않는다: 이름을 붙여 나란히 두거나 --replace.
      const source = file === "-" ? "-" : relative(store.root, resolve(file));
      const lastPlan = [...store.events()].reverse().find((e) => e.type === "plan");
      const prevSource = lastPlan?.type === "plan" ? (lastPlan.source ?? "mshr.yaml") : undefined;
      if (prevSource && prevSource !== source && !values.replace) {
        const name = basename(source).replace(/\.(ya?ml|json)$/, "");
        throw new UsageError(
          `this would replace the graph planned from ${prevSource}${store.graph ? ` (graph ${store.graph})` : ""}. ` +
            `To keep both, give this one a name: msh plan ${file} -g ${name} (then msh -g ${name} <command>, or export MSHR_GRAPH=${name}). ` +
            `To replace it: ${mshCommand("plan")} ${file} --replace`,
        );
      }
      store.append({ type: "plan", graph, source });
      writeCursor(store, store.events().length);
      const nodes = Object.values(graph.nodes);
      const agents = nodes.filter((n) => nodeKind(n) === "agent").length;
      const warnings = planWarnings(graph);
      const warnText = warnings.length > 0 ? `\nhints (not errors):\n${warnings.map((w) => `  ${w.node ? `[${w.node}] ` : ""}${w.message}`).join("\n")}` : "";
      out(`planned ${nodes.length} nodes (${nodes.length - agents} run, ${agents} agent). they show as pending until ${mshCommand("run")}; unchanged nodes then reuse cached results. next: ${mshCommand("run")}${warnText}`, {
        ok: true,
        nodes: nodes.length,
        warnings,
      });
      return 0;
    }

    case "run": {
      const store = requireStore();
      if (!deriveState(store.events()).graph) throw new UsageError(`no graph. run \`${mshCommand("plan")} <file>\` first`);
      // 실행 중이어도 된다: 끝나지 않은 노드는 끝난 뒤 다시 평가되고 나머지는 바로 다시 평가된다.
      const wasRunning = workerPid(store) !== null;
      store.append({ type: "reset" });
      if (values.foreground) {
        await workerMain(store);
        const events = store.events();
        const state = deriveState(events);
        out(renderStatus(state, events), statusJson(state));
      } else {
        startWorker(store);
        out(`${wasRunning ? "re-evaluating with the current files" : "started"}. next: ${mshCommand("wait")}`, { ok: true });
      }
      return 0;
    }

    case "__worker": {
      const store = requireStore();
      const ads = await memberAdapters(store);
      await workerMain(store, { onTick: () => throttledReconcile(store, ads) });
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
      const events = transition(store, { type: "revoke", ids: rest, reason: "msh release" });
      const released = events.flatMap((e) => (e.type === "release" ? e.ids : []));
      out(released.length > 0 ? `released ${released.join(", ")}` : "nothing to release (not claimed)", { ok: true, released });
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

    case "unlock": {
      const who = requireStore().unlock();
      out(who ? `removed the graph lock (held by ${who})` : "no graph lock", { ok: true, removed: who ?? null });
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
        r = await membersUp(store, {
          team: values.team,
          roles: list(values.role),
          count: Number(values.count ?? 1),
          agent: values.agent ?? "claude",
          term: values.term ?? "tmux",
          group: values.group ?? defaultGroup(store.root),
        });
        startWorker(store);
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
      if (!deriveState(store.events()).graph) throw new UsageError("no graph");
      const askCaller = callerOf(values.as, values.session);
      const asker = askCaller?.name ?? "lead";
      // 그래프 수정은 잠금 안에서 일어나니, 동시에 물어 같은 번호를 골랐으면 뒤쪽이 already exists로 실패한다. 다음 번호로 다시.
      let id = "";
      for (let n = 1; ; n++) {
        if (`ask-${n}` in deriveState(store.events()).graph!.nodes) continue;
        id = `ask-${n}`;
        try {
          patchGraph(store, [
            {
              op: "add",
              id,
              node: {
                agent: `Question from ${asker} for the ${values.role} role: ${text()}\nAnswer it in your summary (concise, concrete). Do not change files unless the question asks you to.`,
                role: values.role,
                askedBy: asker,
                ...(askCaller?.session ? { askedSession: askCaller.session } : {}),
                ...(values.wait ? { askWaits: true } : {}),
              },
            },
          ]);
          break;
        } catch (err) {
          if (!(err instanceof PatchError) || !err.errors.some((e) => e.message.startsWith("already exists"))) throw err;
        }
      }
      startWorker(store);
      if (!values.wait) {
        out(`asked ${id}. the answer is sent to you and added to the ${values.role} notes. check: ${mshCommand("show")} ${id}`, { id });
        return 0;
      }
      const deadline = Date.now() + Number(values.timeout ?? 600) * 1000;
      for (;;) {
        const ns = deriveState(store.events()).nodes.get(id);
        if (ns?.status === "succeeded" || ns?.status === "failed") {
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
        const events = store.events();
        const state = deriveState(events);
        const idle = workerPid(store) === null && launchable(state).length === 0 && !membersActive(state, loadMembers(store));
        let reason: string | null = waitReason(state, events, start, idle);
        // 조직 신호는 이유가 없을 때만 본다 (같은 신호는 한 번만 알린다).
        const signals = reason && reason !== "idle" ? [] : newSignals(store, events);
        if (signals.length > 0) reason = "org";
        reason ??= Date.now() >= deadline ? "timeout" : null;
        if (reason) {
          writeCursor(store, events.length);
          const sig = signals.map((s) => `! ${describeSignal(s)}`).join("\n");
          out(`${reasonText(reason)}${sig ? `\n${sig}` : ""}\n${renderStatus(state, events)}`, { reason, signals, ...statusJson(state) });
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
      let ops: PatchOp[];
      if (command === "add") {
        const id = needId(rest);
        const node: NodeSpec = {};
        if (values.run !== undefined) node.run = values.run;
        if (values.agent !== undefined) node.agent = values.agent;
        if (values.needs !== undefined) node.needs = list(values.needs);
        if (values.inputs !== undefined) node.inputs = values.inputs;
        if (values.outputs !== undefined) node.outputs = values.outputs;
        if (values.cwd !== undefined) node.cwd = values.cwd;
        if (values.timeout !== undefined) node.timeout = Number(values.timeout);
        if (values.runner !== undefined) node.runner = values.runner;
        if (values.team !== undefined) node.team = values.team;
        if (values.role !== undefined) node.role = values.role;
        if (values.review !== undefined) node.review = values.review;
        if (values.retries !== undefined) node.retries = Number(values.retries);
        if (values.fixes !== undefined) node.fixes = values.fixes.flatMap((v) => list(v));
        if (values.fingerprint !== undefined) node.fingerprint = values.fingerprint as NodeSpec["fingerprint"];
        ops = [{ op: values.replace ? "replace" : "add", id, node }];
      } else if (command === "assign") {
        const id = needId(rest);
        if (!values.team && !values.lead) throw new UsageError(`usage: ${mshCommand("assign")} <node> --team <t> [--role r] | --lead`);
        ops = [{ op: "assign", id, team: values.lead ? null : values.team!, ...(values.role !== undefined ? { role: values.role || null } : {}) }];
      } else if (command === "team") {
        const [sub, name] = rest;
        if (!name || (sub !== "add" && sub !== "rm" && sub !== "merge")) {
          throw new UsageError(`usage: ${mshCommand("team")} add <name> [--owns glob]... [--runner r] | ${mshCommand("team")} rm <name> | ${mshCommand("team")} merge <name> --into <t>`);
        }
        if (sub === "merge" && !values.into) throw new UsageError(`usage: ${mshCommand("team")} merge <name> --into <t>`);
        // 팀 합치기와 지우기는 세션 규칙이 걸려 있어 core가 검사부터 기록까지 한 잠금 안에서 한다.
        ops = sub === "add" ? [{ op: "team", name, team: { ...(values.owns ? { owns: values.owns } : {}), ...(values.runner ? { runner: values.runner } : {}) } }] : [];
      } else if (command === "rm") {
        if (rest.length === 0) needId(rest);
        ops = rest.map((id) => ({ op: "remove", id }));
      } else if (command === "dep") {
        if (values.needs === undefined) throw new UsageError("missing --needs");
        ops = [{ op: "rewire", id: needId(rest), needs: list(values.needs) }];
      } else if (command === "rerun") {
        if (rest.length === 0) needId(rest);
        ops = rest.map((id) => ({ op: "rerun", id, ...(values.note ? { note: values.note } : {}) }));
      } else {
        const parsed = parseYaml(readInput(rest[0] ?? "-")) as PatchOp[] | { ops: PatchOp[] };
        ops = Array.isArray(parsed) ? parsed : parsed.ops;
        if (!Array.isArray(ops)) throw new UsageError("patch must be a list of ops");
      }
      if (command === "team" && (rest[0] === "merge" || rest[0] === "rm")) {
        let merged: ReturnType<typeof mergeTeams> | undefined;
        try {
          if (rest[0] === "merge") merged = mergeTeams(store, rest[1]!, values.into!);
          else removeTeam(store, rest[1]!);
        } catch (err) {
          if (!(err instanceof PatchError)) throw err;
          for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
          return 1;
        }
        if (hasStarted(store.events())) startWorker(store);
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
      const claimedBefore = [...deriveState(store.events()).nodes].filter(([, ns]) => ns.status === "claimed").map(([id, ns]) => [id, ns.claimedBy, ns.claimSession] as const);
      let result;
      try {
        result = patchGraph(store, ops);
      } catch (err) {
        if (!(err instanceof PatchError)) throw err;
        if (json) console.log(JSON.stringify({ ok: false, errors: err.errors }));
        else for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
        return 1;
      }
      // 맡아 둔 노드가 위쪽 변경으로 풀렸으면 알린다 (리드에게는 출력으로, 멤버에게는 터미널로).
      const after = deriveState(store.events());
      const released = claimedBefore.filter(([id]) => after.nodes.get(id)?.status !== "claimed");
      for (const [id, by, session] of released) await tellReleased(store, id, by, session);
      const releasedText =
        released.length > 0 ? ` claims released (upstream changed): ${released.map(([id, by]) => `${id}${by ? ` [${by}]` : ""}`).join(", ")}; take them again when ready.` : "";
      const started = hasStarted(store.events());
      if (started) startWorker(store);
      const reset = result.reset.length > 0 ? ` will re-evaluate: ${result.reset.join(", ")}.` : "";
      const removed = result.removed.length > 0 ? ` removed: ${result.removed.join(", ")}.` : "";
      const planned = [...store.events()].reverse().find((e) => e.type === "plan");
      const src = planned?.type === "plan" && planned.source && planned.source !== "-" ? planned.source : undefined;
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
      const yamlText = stringifyYaml({ ...graph, nodes });
      if (rest[0]) {
        writeFileSync(rest[0], yamlText);
        out(`wrote ${rest[0]}`, { ok: true, file: rest[0] });
      } else process.stdout.write(json ? JSON.stringify({ ...graph, nodes }) + "\n" : yamlText);
      return 0;
    }

    case "graph": {
      const state = deriveState(requireStore().events());
      out(renderMermaid(state), { graph: state.graph });
      return 0;
    }

    case "next": {
      const store = requireStore();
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
      const before = deriveState(store.events());
      // 대상과 배정을 먼저 확인한다. 아니면 --file, --result-file을 읽지 않고 끝낸다.
      const claim = claimOf(before, id, values.claim, values.takeover, "done");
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
      const dn = before.graph?.nodes[id];
      const declared = dn?.result ?? (dn?.planner ? "planner ops" : undefined);
      if (declared && result === undefined) throw new UsageError(`${id} must hand over a result: ${declared}. Use --result '<json>' or --result-file <file>`);
      // 쥔 멤버의 worktree 반영은 core가 배정의 일부로 한다 (검증 → 반영 예정 → 반영 → 체크포인트 → 완료).
      const r = completeAgent(store, id, { ...claim, summary, outputFile: values.output, ...(result !== undefined ? { result } : {}) });
      startWorker(store);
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
      const claim = claimOf(deriveState(store.events()), id, values.claim, values.takeover, "fail");
      failAgent(store, id, { ...claim, reason: fileText() ?? values.reason });
      startWorker(store);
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
        const budget = values.clear ? null : { ...before.graph.budget, ...(usd !== undefined ? { usd } : {}), ...(runs !== undefined ? { agentRuns: runs } : {}) };
        patchGraph(store, [{ op: "budget", budget }]);
        if (hasStarted(store.events())) startWorker(store);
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
          log = readFileSync(store.logPath(id), "utf8");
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

const cursorPath = (store: Store) => join(store.dir, "wait.cursor");

function readCursor(store: Store): number {
  try {
    return Number(readFileSync(cursorPath(store), "utf8")) || 0;
  } catch {
    return 0;
  }
}

function writeCursor(store: Store, n: number): void {
  writeFileSync(cursorPath(store), String(n));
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
function claimOf(state: ReturnType<typeof deriveState>, id: string, claim: string | undefined, take: boolean | undefined, verb: "done" | "fail"): Claim {
  if (state.graph?.nodes[id]?.agent === undefined || !state.nodes.has(id)) throw new UsageError(`not an agent node: ${id}`);
  if (claim !== undefined && take) throw new UsageError("give either --claim or --takeover, not both");
  // 파일을 읽기 전에 배정부터 본다 (지난 배정이면 Refusal). core가 잠금 안에서 한 번 더 확인한다.
  if (claim !== undefined) {
    if (verb === "done") finishable(state, id, claim);
    else held(state, id, claim);
    return { claim };
  }
  if (take) {
    decide(state, { type: "takeover", id, token: "check" });
    return { takeover: true };
  }
  const ns = state.nodes.get(id)!;
  throw new UsageError(
    `${mshCommand("done")}/fail needs the claim token of your assignment: --claim <token> (${mshCommand("next")} and ${mshCommand("work")} print the exact command). ` +
      `To finish ${id} yourself (it is ${ns.status}${ns.claimedBy ? `, held by ${ns.claimedBy}` : ""}), add --takeover.`,
  );
}

function needId(rest: string[]): string {
  const id = rest[0];
  if (!id) throw new UsageError("missing node id");
  return id;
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
  if (!session || !used || command === undefined || NOT_A_CALL.has(command) || process.env.MSHR_NO_TRACE === "1") return;
  recordCall(session, { dir: used.root, ...(used.graph ? { graph: used.graph } : {}), command });
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
    traceCall();
    // 그래프를 쓰거나 바꾸는 명령이 그래프가 있는 곳에서 끝나면 최근 프로젝트로 기록한다 (데스크톱 앱 사이드바가 쓴다).
    // 보기만 하는 명령은 기록하지 않는다: 열어 둔 화면의 자동 갱신이 다른 프로젝트를 맨 앞으로 올리지 않게.
    const command = commandOf(process.argv.slice(2));
    if (code === 0 && used && command !== undefined && command !== "__worker" && command !== "mcp" && !READ_ONLY.has(command)) {
      recordProject(used.root, Date.now(), used.graph);
    }
  },
  (err: unknown) => {
    console.error(`msh: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = err instanceof UsageError ? 2 : 1;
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
