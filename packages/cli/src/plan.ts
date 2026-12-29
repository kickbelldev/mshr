import { existsSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { graphName, graphRoot, preparePlan, installPlan, missingSkills, mshCommand, nodeKind, planWarnings, type GraphSpec, type NodeKind, type Store } from "@mshr/core";
import { parse as parseYaml } from "yaml";
import { readInput, UsageError } from "./input.js";

/** 파일을 적지 않은 msh plan이 읽는 그래프 파일. */
const DEFAULT_GRAPH = "mshr.yaml";

/** YAML 1.2는 JSON을 포함하므로 둘 다 같은 파서로 읽는다. */
function loadGraph(file: string | undefined): GraphSpec {
  if (file === undefined && !existsSync(DEFAULT_GRAPH)) {
    throw new UsageError(`no ${DEFAULT_GRAPH} in ${process.cwd()}. write your graph there, or name another file: ${mshCommand("plan")} <file>. how to write one: msh skill`);
  }
  const text = readInput(file ?? DEFAULT_GRAPH);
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

export function planCommand(
  named: string | undefined,
  replace: boolean,
  json: boolean,
  openOrInit: () => Store,
  out: (text: string, data: unknown) => void,
  strict = false,
): number {
  const { graph, errors } = preparePlan(loadGraph(named), strict);
  if (errors.length === 0) errors.push(...missingSkills({ root: graphRoot(process.cwd(), graphName()) ?? process.cwd(), graph: graphName() }, graph.nodes));
  const file = named ?? DEFAULT_GRAPH;
  if (errors.length > 0) {
    if (json) console.log(JSON.stringify({ ok: false, errors }));
    else for (const e of errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
    return 1;
  }
  const store = openOrInit();
  const source = file === "-" ? "-" : relative(store.root, resolve(file));
  const result = installPlan(store, graph, source, replace);
  if ("warning" in result) throw new UsageError(result.warning);
  if (result.kind === "running") {
    throw new UsageError(`a run is in progress; use ${mshCommand("add")}/rm/dep/patch to change the graph, or wait for it to finish`);
  }
  if (result.kind === "conflict") {
    const name = basename(source).replace(/\.(ya?ml|json)$/, "");
    throw new UsageError(
      `this would replace the graph planned from ${result.source}${store.graph ? ` (graph ${store.graph})` : ""}. ` +
        `To keep both, give this one a name: msh plan ${file} -g ${name} (then msh -g ${name} <command>, or export MSHR_GRAPH=${name}). ` +
        `To replace it: ${mshCommand("plan")} ${file} --replace`,
    );
  }
  const nodes = Object.values(graph.nodes);
  const count = (kind: NodeKind) => nodes.filter((n) => nodeKind(n) === kind).length;
  const approvals = count("approval");
  const warnings = planWarnings(graph);
  const warnText = warnings.length > 0 ? `\nhints (not errors):\n${warnings.map((w) => `  ${w.node ? `[${w.node}] ` : ""}${w.message}`).join("\n")}` : "";
  out(`planned ${nodes.length} nodes (${count("run")} run, ${count("agent")} agent${approvals ? `, ${approvals} approval` : ""}). they show as pending until ${mshCommand("run")}; unchanged nodes then reuse cached results. next: ${mshCommand("run")}${warnText}`, {
    ok: true,
    nodes: nodes.length,
    warnings,
  });
  return 0;
}
