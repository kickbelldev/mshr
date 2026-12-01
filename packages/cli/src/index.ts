#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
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
  loadMembers,
  membersActive,
  expandReviews,
  expandTemplates,
  planWarnings,
  addNote,
  readNotes,
  loadAdapter,
  updateMember,
  graphName,
  applyWorktree,
  sharePaths,
  explainNode,
  renderExplanation,
  budgetUse,
  describeBudget,
  overBudget,
  buildMapData,
  claimForClient,
  releaseExpired,
  clientWorking,
  checkClaim,
  observeAssignment,
  type ApplyHook,
  DEFAULT_LEASE_MINUTES,
  shellQuote,
} from "@mshr/core";
import { CONNECTORS, connectorFor, detectClient } from "./connectors.js";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { renderMapHtml } from "./map.js";
import { renderClientTasks, renderMermaid, renderStatus, renderTask, statusJson, waitReason } from "./render.js";
import {
  adapterFor,
  checkTeamRemovable,
  memberAdapters,
  mergeTeamOps,
  moveMembersAfterMerge,
  membersDown,
  membersUp,
  moveMember,
  newSignals,
  orgView,
  taskText,
  throttledReconcile,
  work,
} from "./members.js";

const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/**
 * 에이전트용 사용법(SKILL.md)과 부록(references/<name>.md). 배포된 패키지에는 skill/에 들어 있고, 저장소에서는 skills/mshr/를 본다.
 */
function skillPath(part?: string): string {
  const file = part ? `references/${part}.md` : "SKILL.md";
  const candidates = [`../skill/${file}`, `../../../skills/mshr/${file}`].map((p) => fileURLToPath(new URL(p, import.meta.url)));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new UsageError(part ? `no skill section "${part}" (try: msh skill teams)` : "SKILL.md not found in this installation");
  return found;
}

const HELP = `msh ${VERSION}: task graph runtime for AI agents

Plan
  msh init                     create .mshr/ state directory
  msh plan [file|-] [--replace]   validate and load a graph (YAML or JSON, default mshr.yaml)
  msh -g <name> <command>      work on a named graph (several graphs side by side; or export MSHR_GRAPH=<name>)

Edit (applied atomically; only changed nodes and their descendants re-run)
  msh add <id> --run "cmd" | --agent "text" [--needs a,b] [--inputs glob]... [--outputs glob]...
               [--runner claude|codex|host|<name>] [--model fast|default|deep|<name>]
               [--team t] [--role r] [--review role]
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
  msh next --all [--client claude-code|codex] [--lease 60]
                               claim every ready agent node for you, each with a prompt
                               to hand to one subagent of your client (runs visibly, in parallel)
  msh done <id> [--summary s | --file f] [--output file] [--claim token]
  msh fail <id> [--reason s | --file f] [--claim token]
                               --claim: only if this assignment is still yours (subagents get it in their prompt)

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
  msh work --as <member> [--team t --role r]   (inside a member session) wait for and claim your next node
  msh task <id>                show a node's task again
  msh release <id>...          put claimed nodes back in the queue

Setup
  msh connect [claude-code|codex] [--force]   set up subagents for your client (writes their definitions)
  msh skill [teams|clients] [--path]   print the agent skill (SKILL.md) to give your agent, or its file path;
                               'teams' prints the guide for teams of interactive members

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
  return [...picked, "", "  global: -g <name> (named graph, or MSHR_GRAPH), --json, --help"].join("\n");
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

function requireStore(): Store {
  const store = Store.find(process.cwd());
  if (!store) {
    // 이름 있는 그래프만 있을 수 있다
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
      const names = Store.graphs(dir);
      if (names.length > 0) {
        throw new UsageError(`no ${graphName() ? `graph ${graphName()}` : "default graph"} here. named graphs: ${names.join(", ")} (use msh -g <name> ...)`);
      }
      if (graphName() && existsSync(join(dir, ".mshr", "events.jsonl"))) {
        throw new UsageError(
          `named graph "${graphName()}" (from ${process.argv.includes("-g") || process.argv.includes("--graph") ? "-g" : "MSHR_GRAPH"}) not found in ${dir}; ` +
            "this project has only the default graph (unset MSHR_GRAPH, or msh plan <file> -g <name>)",
        );
      }
      if (dirname(dir) === dir) break;
    }
    throw new UsageError("no .mshr/ found. run `msh plan <file>` first");
  }
  return store;
}

function startWorker(store: Store): void {
  if (workerPid(store) !== null) return;
  const cli = fileURLToPath(import.meta.url);
  spawn(process.execPath, [cli, "__worker"], { cwd: store.root, detached: true, stdio: "ignore" }).unref();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      json: { type: "boolean" },
      foreground: { type: "boolean" },
      timeout: { type: "string" },
      summary: { type: "string" },
      output: { type: "string" },
      reason: { type: "string" },
      log: { type: "boolean" },
      run: { type: "string" },
      agent: { type: "string" },
      needs: { type: "string" },
      inputs: { type: "string", multiple: true },
      outputs: { type: "string", multiple: true },
      usd: { type: "string" },
      runs: { type: "string" },
      clear: { type: "boolean" },
      out: { type: "string" },
      open: { type: "boolean" },
      cwd: { type: "string" },
      fingerprint: { type: "string" },
      replace: { type: "boolean" },
      runner: { type: "string" },
      note: { type: "string" },
      as: { type: "string" },
      team: { type: "string" },
      into: { type: "string" },
      role: { type: "string" },
      owns: { type: "string", multiple: true },
      lead: { type: "boolean" },
      wait: { type: "boolean" },
      review: { type: "string" },
      count: { type: "string", short: "n" },
      term: { type: "string" },
      group: { type: "string" },
      retries: { type: "string" },
      fixes: { type: "string", multiple: true },
      result: { type: "string" },
      "result-file": { type: "string" },
      file: { type: "string" },
      graph: { type: "string", short: "g" },
      path: { type: "boolean" },
      all: { type: "boolean" },
      client: { type: "string" },
      lease: { type: "string" },
      claim: { type: "string" },
      model: { type: "string" },
      force: { type: "boolean" },
    },
  });
  const [command, ...rest] = positionals;
  // 이름 있는 그래프: 하위 프로세스(워커, 멤버)도 같은 그래프를 보도록 환경 변수로 넘긴다.
  if (values.graph) process.env.MSHR_GRAPH = values.graph;
  // 긴 글(노트, 질문, 요약, 실패 이유)은 --file로 넘길 수 있다. 셸 인용 문제와 권한 확인을 피한다.
  // --file은 쓰는 명령이 필요할 때 읽는다 (done/fail은 배정을 관찰한 뒤에 읽어야 한다).
  let fileCache: string | undefined;
  const readFileText = (): string | undefined => (values.file !== undefined ? (fileCache ??= readFileSync(values.file, "utf8").trim()) : undefined);
  const text = (): string => readFileText() ?? rest.join(" ");
  const json = values.json === true;
  // 이름 있는 그래프에서는 안내 명령에도 -g를 붙인다 (그대로 복사해도 같은 그래프를 다루게).
  const withGraph = (t: string) => {
    const g = graphName();
    return g ? t.replace(/\bmsh (?!-g )(?=[a-z])/g, `msh -g ${g} `) : t;
  };
  const out = (text: string, data: unknown) => console.log(json ? JSON.stringify(data) : withGraph(text));

  if (values.version) return console.log(VERSION), 0;
  if (!command) return console.log(HELP), 0;
  if (values.help) return console.log(helpFor(command)), 0;

  switch (command) {
    case "connect": {
      const name = rest[0] ?? detectClient();
      if (!name) {
        out(
          ["usage: msh connect <client>", ...Object.values(CONNECTORS).map((c) => `  ${c.name.padEnd(12)} ${c.description}`)].join("\n"),
          { clients: Object.values(CONNECTORS).map((c) => ({ name: c.name, description: c.description })) },
        );
        return 0;
      }
      const connector = connectorFor(name);
      const root = Store.find(process.cwd())?.root ?? process.cwd();
      const written: string[] = [];
      const kept: string[] = [];
      for (const [rel, content] of Object.entries(connector.setupFiles())) {
        const path = join(root, rel);
        if (existsSync(path) && !values.force && readFileSync(path, "utf8") !== content) {
          kept.push(rel);
          continue;
        }
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
        written.push(rel);
      }
      const lines = [
        ...written.map((f) => `wrote ${f}`),
        ...kept.map((f) => `kept ${f} (changed by you; --force to overwrite)`),
        "",
        connector.guide,
      ];
      out(lines.join("\n"), { client: connector.name, written, kept, guide: connector.guide });
      return 0;
    }

    case "skill": {
      const path = skillPath(rest[0]);
      if (values.path) console.log(path);
      else process.stdout.write(readFileSync(path, "utf8"));
      return 0;
    }

    case "init": {
      const store = Store.init(process.cwd());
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
      const store = Store.find(process.cwd()) ?? Store.init(process.cwd());
      if (workerPid(store) !== null) {
        throw new UsageError("a run is in progress; use msh add/rm/dep/patch to change the graph, or wait for it to finish");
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
            `To replace it: msh plan ${file} --replace`,
        );
      }
      store.withLock(() => store.append({ type: "plan", graph, source }));
      writeCursor(store, store.events().length);
      const nodes = Object.values(graph.nodes);
      const agents = nodes.filter((n) => nodeKind(n) === "agent").length;
      const warnings = planWarnings(graph);
      const warnText = warnings.length > 0 ? `\nhints (not errors):\n${warnings.map((w) => `  ${w.node ? `[${w.node}] ` : ""}${w.message}`).join("\n")}` : "";
      out(`planned ${nodes.length} nodes (${nodes.length - agents} run, ${agents} agent). they show as pending until msh run; unchanged nodes then reuse cached results. next: msh run${warnText}`, {
        ok: true,
        nodes: nodes.length,
        warnings,
      });
      return 0;
    }

    case "run": {
      const store = requireStore();
      if (!deriveState(store.events()).graph) throw new UsageError("no graph. run `msh plan <file>` first");
      // 실행 중이어도 된다: 끝나지 않은 노드는 끝난 뒤 다시 평가되고 나머지는 바로 다시 평가된다.
      const wasRunning = workerPid(store) !== null;
      // 완료·실패 판정과 같은 잠금: 판정 도중에 노드가 다시 평가되지 않게.
      store.withLock(() => store.append({ type: "reset" }));
      if (values.foreground) {
        await workerMain(store);
        const events = store.events();
        const state = deriveState(events);
        out(renderStatus(state, events), statusJson(state));
      } else {
        startWorker(store);
        out(wasRunning ? "re-evaluating with the current files. next: msh wait" : "started. next: msh wait", { ok: true });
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
      if (!values.as) throw new UsageError("usage: msh work --as <member> [--team t --role r]");
      const r = await work(store, values.as, { team: values.team, roles: values.role ? list(values.role) : undefined }, Number(values.timeout ?? 120));
      out(r.text, r.data);
      return 0;
    }

    case "task": {
      const r = taskText(requireStore(), needId(rest));
      out(r.text, r.data);
      return 0;
    }

    case "release": {
      const store = requireStore();
      if (rest.length === 0) needId(rest);
      store.withLock(() => store.append({ type: "release", ids: rest, reason: "msh release" }));
      out(`released ${rest.join(", ")}`, { ok: true });
      return 0;
    }

    case "members": {
      const store = requireStore();
      const sub = rest[0] ?? "list";
      let r;
      if (sub === "up") {
        if (!values.team || !values.role) {
          throw new UsageError("usage: msh members up --team <t> --role <r[,r2]> [-n 1] [--agent claude] [--term tmux]");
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
      if (!values.role || !text()) throw new UsageError('usage: msh note --role <r> "text"|--file f [--as me]');
      addNote(store, values.role, text(), values.as ?? "lead");
      out(`noted for role ${values.role}`, { ok: true });
      return 0;
    }

    case "notes": {
      const store = requireStore();
      if (!values.role) throw new UsageError("usage: msh notes --role <r>");
      const text = readNotes(store, values.role, 100_000);
      out(text || `no notes for role ${values.role}`, { role: values.role, notes: text });
      return 0;
    }

    case "ask": {
      const store = requireStore();
      if (!values.role || !text()) throw new UsageError('usage: msh ask --role <r> "question"|--file f [--as me] [--wait]');
      if (!deriveState(store.events()).graph) throw new UsageError("no graph");
      const asker = values.as ?? "lead";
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
        out(`asked ${id}. the answer is sent to you and added to the ${values.role} notes. check: msh show ${id}`, { id });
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
          out(`no answer yet for ${id}. check later: msh show ${id}`, { id, status: ns?.status });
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
      if (!values.team) throw new UsageError("usage: msh move <member> --team <t> [--role r]");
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
        // 서브에이전트가 msh done 없이 사라진 노드: 기한이 지나면 다시 ready로 (리드가 다시 넘긴다).
        releaseExpired(store);
        const events = store.events();
        const state = deriveState(events);
        // 클라이언트 서브에이전트가 쥔 노드는 진행 중이다 (msh done을 부르면 아래 노드가 이어진다).
        const idle = workerPid(store) === null && launchable(state).length === 0 && !membersActive(state, loadMembers(store)) && !clientWorking(state);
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
      const store = Store.find(process.cwd()) ?? Store.init(process.cwd());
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
        if (values.model !== undefined) node.model = values.model;
        if (values.team !== undefined) node.team = values.team;
        if (values.role !== undefined) node.role = values.role;
        if (values.review !== undefined) node.review = values.review;
        if (values.retries !== undefined) node.retries = Number(values.retries);
        if (values.fixes !== undefined) node.fixes = values.fixes.flatMap((v) => list(v));
        if (values.fingerprint !== undefined) node.fingerprint = values.fingerprint as NodeSpec["fingerprint"];
        ops = [{ op: values.replace ? "replace" : "add", id, node }];
      } else if (command === "assign") {
        const id = needId(rest);
        if (!values.team && !values.lead) throw new UsageError("usage: msh assign <node> --team <t> [--role r] | --lead");
        ops = [{ op: "assign", id, team: values.lead ? null : values.team!, ...(values.role !== undefined ? { role: values.role || null } : {}) }];
      } else if (command === "team") {
        const [sub, name] = rest;
        if (!name || (sub !== "add" && sub !== "rm" && sub !== "merge")) {
          throw new UsageError("usage: msh team add <name> [--owns glob]... [--runner r] | msh team rm <name> | msh team merge <name> --into <t>");
        }
        if (sub === "merge" && !values.into) throw new UsageError("usage: msh team merge <name> --into <t>");
        if (sub === "rm") checkTeamRemovable(store, name);
        ops = sub === "merge" ? mergeTeamOps(store, name, values.into!) : [
          sub === "rm"
            ? { op: "team", name, team: null }
            : { op: "team", name, team: { ...(values.owns ? { owns: values.owns } : {}), ...(values.runner ? { runner: values.runner } : {}) } },
        ];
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
      if (command === "team" && rest[0] === "merge") {
        try {
          patchGraph(store, ops);
        } catch (err) {
          if (!(err instanceof PatchError)) throw err;
          for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
          return 1;
        }
        const moved = moveMembersAfterMerge(store, rest[1]!, values.into!);
        if (hasStarted(store.events())) startWorker(store);
        const nodes = ops.filter((o) => o.op === "assign").length;
        out(`merged team ${rest[1]} into ${values.into}: ${nodes} node(s)${moved.length ? `, members ${moved.join(", ")}` : ""} moved (work in progress kept)`, {
          ok: true,
          nodes,
          members: moved,
        });
        return 0;
      }
      const before = deriveState(store.events());
      const claimedBefore = [...before.nodes].filter(([, ns]) => ns.status === "claimed").map(([id, ns]) => [id, ns.claimedBy, memberClaim(before, id)] as const);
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
      // 팀 멤버의 claim이 풀렸을 때만 멤버에게 알린다 (같은 이름의 클라이언트 claim이 멤버 상태를 바꾸지 않게).
      for (const [id, , member] of released) await tellReleased(store, id, member);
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
      const save = src && changesGraph ? ` (${src} no longer matches; save with: msh export ${src})` : "";
      out(`applied ${ops.length} op(s).${reset}${removed}${releasedText}${save} next: ${started ? "msh wait" : "msh run"}`, {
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
      if (values.all) {
        const name = values.client ?? detectClient();
        const connector = name ? connectorFor(name) : undefined;
        // 그래프를 고른 방법 그대로(-g main 포함) 넘긴다: 서브에이전트 환경의 MSHR_GRAPH가 다를 수 있다.
        // 기본 그래프도 -g main으로 적는다: 서브에이전트 환경에 다른 MSHR_GRAPH가 있어도 이 그래프를 가리키게.
        const g = process.env.MSHR_GRAPH || "main";
        const tasks = claimForClient(store, {
          as: connector?.name ?? "subagent",
          leaseMinutes: values.lease !== undefined ? leaseMinutes(values.lease) : DEFAULT_LEASE_MINUTES,
          msh: `msh -g ${shellQuote(g)}`,
        });
        const withDispatch = tasks.map((t) => (connector ? { ...t, dispatch: connector.dispatch(t, { root: store.root }) } : t));
        const hint = tasks.length === 0 ? "nothing to hand over; msh wait" : connector ? connector.hint(tasks.length) : "Start one subagent per task, all at once, each with its prompt. Then msh wait.";
        out(renderClientTasks(withDispatch, connector?.name, hint), { client: connector?.name ?? null, hint, tasks: withDispatch });
        return 0;
      }
      const task = claimNext(store, { only: rest[0] });
      if (!task) {
        out("no agent node is ready", { task: null });
        return 0;
      }
      out(renderTask(task), { task });
      return 0;
    }

    case "done": {
      const store = requireStore();
      const id = needId(rest);
      const claim = values.claim;
      // 배정을 먼저 관찰한다. 파일(--file, --result-file)을 읽고 worktree를 반영하는 동안 노드가 바뀌면 core가 잠금 안에서 거절한다.
      const before = deriveState(store.events());
      const claimed = before.nodes.get(id);
      if (claimed) checkClaim(id, claimed, claim);
      const seen = observeAssignment(before, id);
      const summary = readFileText() ?? values.summary;
      // 팀 멤버가 맡은 노드만 멤버의 작업 공간과 상태를 다룬다 (클라이언트 이름이 멤버 이름과 같아도 섞이지 않게).
      const by = memberClaim(before, id);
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
      const member = by ? loadMembers(store)[by] : undefined;
      const graphNow = before.graph;
      // 멤버 작업 공간의 변경 반영은 core가 배정을 대조한 뒤, 같은 잠금 안에서만 한다 (다른 배정의 worktree가 반영되지 않게).
      const apply: ApplyHook | undefined =
        member?.worktree && member.base && graphNow
          ? () => {
              const applied = applyWorktree(store, member.worktree!, member.base!, `${id}: ${summary ?? "done"}`, sharePaths(graphNow));
              if (!applied.ok) {
                return {
                  ok: false,
                  reason:
                    `could not apply ${by}'s changes to the main tree (${applied.files.join(", ")}): ${applied.error}. ` +
                    `They are kept as commit ${applied.commit.slice(0, 10)}; rerun the node to redo it on the current tree.`,
                };
              }
              updateMember(store, by!, { base: undefined });
              return { ok: true, files: applied.files };
            }
          : undefined;
      const r = completeAgent(store, id, {
        summary,
        outputFile: values.output,
        ...(result !== undefined ? { result } : {}),
        ...(claim !== undefined ? { claim } : {}),
        ...(seen ? { seen } : {}),
        ...(apply ? { apply } : {}),
      });
      freeMember(store, by);
      startWorker(store);
      if (r.failed) {
        out(`${id} failed: ${r.failed}`, { ok: false, reason: r.failed });
        return 1;
      }
      await deliverAnswer(store, before.graph?.nodes[id], id, summary ?? "done");
      out(`${id} done. next: msh wait`, { ok: true });
      return 0;
    }

    case "fail": {
      const store = requireStore();
      const id = needId(rest);
      // 배정을 먼저 관찰하고 나서 --file을 읽는다 (읽는 사이 바뀌면 core가 거절한다).
      const now = deriveState(store.events());
      const seen = observeAssignment(now, id);
      const by = memberClaim(now, id);
      failAgent(store, id, readFileText() ?? values.reason, values.claim, seen);
      freeMember(store, by);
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
      if (!data) throw new UsageError("no graph: msh plan first");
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
      out(`wrote ${relative(process.cwd(), file) || file}${values.open ? "" : " (open it in a browser, or msh map --open)"}`, { ok: true, file });
      return 0;
    }

    case "budget": {
      const store = requireStore();
      const before = deriveState(store.events());
      if (!before.graph) throw new UsageError("no graph: msh plan first");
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
      out(`budget: ${describeBudget(after.graph?.budget, use)}${over ? `\nreached: ${over}. new agent runs are on hold until you raise it (msh budget --usd n / --runs n)` : ""}`, {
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
        `full output: msh show ${id} --log`,
      ];
      out(lines.join("\n"), { id, node, state: ns });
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

/** msh ask로 만든 질문 노드가 끝나면 물어본 멤버의 터미널에 답을 넣어 준다. */
async function deliverAnswer(store: Store, node: NodeSpec | undefined, id: string, answer: string): Promise<void> {
  if (!node?.askedBy) return;
  const m = loadMembers(store)[node.askedBy];
  if (!m?.term || !m.target || m.state === "dead") return;
  try {
    const adapter = await adapterFor(m.term);
    adapter.send(m.target, `[msh] Answer to your question ${id}: ${answer.replace(/\s+/g, " ").slice(0, 600)}`);
  } catch {
    // 전달 실패: msh show로 볼 수 있다
  }
}

/** 멤버가 맡은 노드가 풀렸다: 하던 일을 멈추고 다시 받으라고 알린다. */
async function tellReleased(store: Store, id: string, by: string | undefined): Promise<void> {
  if (!by) return;
  const m = loadMembers(store)[by];
  if (!m) return;
  freeMember(store, by);
  if (!m.term || !m.target || m.state === "dead") return;
  try {
    (await adapterFor(m.term)).send(m.target, `[msh] Your task ${id} was reset because something it depends on changed. Stop working on it and run: msh work --as ${by}`);
  } catch {
    // 전달 실패: 멤버가 done 할 때 거절된다
  }
}

/** --lease 값: 분 단위 숫자, 0은 기한 없음. "5m" 같은 값은 거절한다 (NaN이 기한 없음으로 새지 않게). */
function leaseMinutes(v: string): number {
  if (!/^\d+(\.\d+)?$/.test(v.trim())) throw new UsageError(`--lease takes minutes as a number (0 for no limit), got "${v}"`);
  return Number(v);
}

/** 팀 멤버가 claim한 노드면 그 멤버 이름 (클라이언트 서브에이전트나 리드의 claim이면 없음). */
function memberClaim(state: ReturnType<typeof deriveState>, id: string): string | undefined {
  const ns = state.nodes.get(id);
  return ns?.claimOwner === "client" ? undefined : ns?.claimedBy;
}

function freeMember(store: Store, name: string | undefined): void {
  if (name && loadMembers(store)[name]) updateMember(store, name, { state: "idle", task: undefined });
}

function needId(rest: string[]): string {
  const id = rest[0];
  if (!id) throw new UsageError("missing node id");
  return id;
}

function reasonText(reason: string): string {
  switch (reason) {
    case "agent":
      return "agent node ready. next: msh next (or msh next --all --client <client> to hand them all to subagents)";
    case "failed":
      return "a node failed. inspect: msh show <id> --log";
    case "done":
      return "all nodes finished";
    case "idle":
      return "nothing is running and nothing can start";
    case "org":
      return "the team setup needs a decision (see signals). check: msh org";
    case "budget":
      return "the budget is used up; new agent runs are on hold. raise it (msh budget --usd n / --runs n) or stop";
    default:
      return "still running (timeout). next: msh wait";
  }
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (err: unknown) => {
    console.error(`msh: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = err instanceof UsageError ? 2 : 1;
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
