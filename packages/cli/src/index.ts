#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { nodeKind, validateGraph, type GraphSpec } from "@mshr/core";
import { parse as parseYaml } from "yaml";

const VERSION = "0.0.0";

const HELP = `msh ${VERSION}: task graph runtime for AI agents

Plan
  msh init                     create .mshr/ state directory
  msh plan <file>              validate and load a graph (mshr.yaml or .json)
  msh add <id> --run|--agent   add a node
  msh rm <id>                  remove a node
  msh dep <id> --needs a,b     change dependencies
  msh patch <ops.json>         apply edit operations atomically

Run
  msh run                      start the background worker
  msh wait [--timeout 60]      block until the agent is needed
  msh next                     claim the next agent node
  msh done <id> [--summary]    complete an agent node
  msh fail <id> [--reason]     fail an agent node

Inspect
  msh status                   one-screen summary
  msh show <id> [--log]        node details / raw output
  msh graph [--format mermaid] print the graph

All commands accept --json. See docs/design.md.
Only "plan" (validation only) is implemented so far.`;

function loadGraph(file: string): GraphSpec {
  const text = readFileSync(file, "utf8");
  return (file.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as GraphSpec;
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      json: { type: "boolean" },
    },
  });
  const [command, ...rest] = positionals;

  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  if (values.help || !command) {
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case "plan": {
      const file = rest[0] ?? "mshr.yaml";
      const graph = loadGraph(file);
      const errors = validateGraph(graph);
      if (values.json) {
        console.log(JSON.stringify({ ok: errors.length === 0, errors }));
      } else if (errors.length > 0) {
        for (const e of errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
      } else {
        const nodes = Object.values(graph.nodes);
        const agents = nodes.filter((n) => nodeKind(n) === "agent").length;
        console.log(`ok: ${nodes.length} nodes (${nodes.length - agents} run, ${agents} agent)`);
      }
      return errors.length === 0 ? 0 : 1;
    }
    default:
      console.error(`msh: "${command}" is not implemented yet`);
      return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
