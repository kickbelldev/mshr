#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  claimNext,
  completeAgent,
  deriveState,
  failAgent,
  launchable,
  nodeKind,
  Store,
  validateGraph,
  workerMain,
  workerPid,
  type GraphSpec,
} from "@mshr/core";
import { parse as parseYaml } from "yaml";
import { renderStatus, renderTask, statusJson, waitReason } from "./render.js";

const VERSION = "0.0.0";

const HELP = `msh ${VERSION}: task graph runtime for AI agents

Plan
  msh init                     create .mshr/ state directory
  msh plan [file]              validate and load a graph (default mshr.yaml)

Run
  msh run [--foreground]       evaluate the graph; ready nodes run in parallel
  msh wait [--timeout 60]      block until the agent is needed
  msh next [id]                claim the next agent node
  msh done <id> [--summary s] [--output file]
  msh fail <id> [--reason s]

Inspect
  msh status                   one-screen summary
  msh show <id> [--log]        node details / raw output

Most commands accept --json. Not yet: add, rm, dep, patch, graph.`;

class UsageError extends Error {}

function loadGraph(file: string): GraphSpec {
  const text = readFileSync(file, "utf8");
  return (file.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as GraphSpec;
}

function requireStore(): Store {
  const store = Store.find(process.cwd());
  if (!store) throw new UsageError("no .mshr/ found. run `msh plan <file>` first");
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
    },
  });
  const [command, ...rest] = positionals;
  const json = values.json === true;
  const out = (text: string, data: unknown) => console.log(json ? JSON.stringify(data) : text);

  if (values.version) return console.log(VERSION), 0;
  if (values.help || !command) return console.log(HELP), 0;

  switch (command) {
    case "init": {
      const store = Store.init(process.cwd());
      out(`initialized ${store.dir}`, { ok: true, dir: store.dir });
      return 0;
    }

    case "plan": {
      const file = rest[0] ?? "mshr.yaml";
      const graph = loadGraph(file);
      const errors = validateGraph(graph);
      if (errors.length > 0) {
        if (json) console.log(JSON.stringify({ ok: false, errors }));
        else for (const e of errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
        return 1;
      }
      const store = Store.find(process.cwd()) ?? Store.init(process.cwd());
      if (workerPid(store) !== null) throw new UsageError("a run is in progress; wait for it to finish first");
      store.append({ type: "plan", graph });
      const nodes = Object.values(graph.nodes);
      const agents = nodes.filter((n) => nodeKind(n) === "agent").length;
      out(`planned ${nodes.length} nodes (${nodes.length - agents} run, ${agents} agent). next: msh run`, {
        ok: true,
        nodes: nodes.length,
      });
      return 0;
    }

    case "run": {
      const store = requireStore();
      if (!deriveState(store.events()).graph) throw new UsageError("no graph. run `msh plan <file>` first");
      if (workerPid(store) !== null) {
        out("already running. next: msh wait", { ok: true, alreadyRunning: true });
        return 0;
      }
      store.append({ type: "reset" });
      if (values.foreground) {
        await workerMain(store);
        const state = deriveState(store.events());
        out(renderStatus(state), statusJson(state));
      } else {
        startWorker(store);
        out("started. next: msh wait", { ok: true });
      }
      return 0;
    }

    case "__worker": {
      await workerMain(requireStore());
      return 0;
    }

    case "wait": {
      const store = requireStore();
      const timeoutMs = Number(values.timeout ?? 60) * 1000;
      const start = store.events().length;
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const events = store.events();
        const state = deriveState(events);
        const idle = workerPid(store) === null && launchable(state).length === 0;
        const reason = waitReason(state, events.slice(start), idle) ?? (Date.now() >= deadline ? "timeout" : null);
        if (reason) {
          out(`${reasonText(reason)}\n${renderStatus(state)}`, { reason, ...statusJson(state) });
          return 0;
        }
        await sleep(200);
      }
    }

    case "next": {
      const store = requireStore();
      const task = claimNext(store, rest[0]);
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
      completeAgent(store, id, { summary: values.summary, outputFile: values.output });
      startWorker(store);
      out(`${id} done. next: msh wait`, { ok: true });
      return 0;
    }

    case "fail": {
      const store = requireStore();
      const id = needId(rest);
      failAgent(store, id, values.reason);
      out(`${id} failed`, { ok: true });
      return 0;
    }

    case "status": {
      const state = deriveState(requireStore().events());
      out(renderStatus(state), statusJson(state));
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

function needId(rest: string[]): string {
  const id = rest[0];
  if (!id) throw new UsageError("missing node id");
  return id;
}

function reasonText(reason: string): string {
  switch (reason) {
    case "agent":
      return "agent node ready. next: msh next";
    case "failed":
      return "a node failed. inspect: msh show <id> --log";
    case "done":
      return "all nodes finished";
    case "idle":
      return "nothing is running and nothing can start";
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
