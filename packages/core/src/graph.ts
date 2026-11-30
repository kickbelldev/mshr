import { HOST, PRESET_RUNNERS } from "./runners.js";
import type { GraphSpec, NodeKind, NodeSpec } from "./types.js";

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export interface ValidationError {
  node?: string;
  message: string;
}

export function nodeKind(node: NodeSpec): NodeKind {
  return node.run !== undefined ? "run" : "agent";
}

/** 그래프 구조를 검사한다. 오류가 없으면 빈 배열. */
export function validateGraph(graph: GraphSpec): ValidationError[] {
  const errors: ValidationError[] = [];
  if (graph.version !== 1) {
    errors.push({ message: `unsupported version: ${String(graph.version)}` });
  }
  if (!graph.nodes || typeof graph.nodes !== "object") {
    errors.push({ message: "graph must have a `nodes` map" });
    return errors;
  }
  const ids = Object.keys(graph.nodes);
  for (const id of ids) {
    const node = graph.nodes[id]!;
    if (!ID_PATTERN.test(id)) errors.push({ node: id, message: "invalid node id" });
    const hasRun = typeof node.run === "string";
    const hasAgent = typeof node.agent === "string";
    if (hasRun === hasAgent) {
      errors.push({ node: id, message: "node must have exactly one of `run` or `agent`" });
    }
    if (node.fingerprint !== undefined && node.fingerprint !== "log" && node.fingerprint !== "exit") {
      errors.push({ node: id, message: "fingerprint must be `log` or `exit`" });
    }
    if (node.timeout !== undefined && !(typeof node.timeout === "number" && node.timeout > 0)) {
      errors.push({ node: id, message: "timeout must be a positive number of seconds" });
    }
    const runner = node.runner ?? graph.runner;
    if (node.runner !== undefined && hasRun) errors.push({ node: id, message: "`runner` only applies to agent nodes" });
    if (runner !== undefined && runner !== HOST && !(runner in PRESET_RUNNERS) && !(runner in (graph.runners ?? {}))) {
      errors.push({ node: id, message: `unknown runner: ${runner}` });
    }
    if (node.retries !== undefined && !(Number.isInteger(node.retries) && node.retries >= 0)) {
      errors.push({ node: id, message: "retries must be a non-negative integer" });
    }
    if ((node.team !== undefined || node.role !== undefined) && hasRun) {
      errors.push({ node: id, message: "`team` and `role` only apply to agent nodes" });
    }
    if (node.team !== undefined && !(node.team in (graph.teams ?? {}))) {
      errors.push({ node: id, message: `unknown team: ${node.team}` });
    }
    if (node.review !== undefined && hasRun) errors.push({ node: id, message: "`review` only applies to agent nodes" });
    if (node.fixes !== undefined) {
      const targets = Array.isArray(node.fixes) ? node.fixes : [node.fixes];
      for (const t of targets) {
        if (typeof t !== "string" || !(t in graph.nodes)) errors.push({ node: id, message: `fixes: unknown node ${String(t)}` });
        else if (!upstreamOf(graph, id).has(t)) errors.push({ node: id, message: `fixes: ${t} is not upstream of ${id}; a fix only helps if this node runs after it` });
      }
    }
    if (node.each !== undefined || node.vars !== undefined) errors.push({ node: id, message: "`each`/`vars` were not expanded (internal error)" });
    if (node.report !== undefined) {
      if (typeof node.report !== "string") errors.push({ node: id, message: "`report` must be a regex string" });
      else {
        try {
          new RegExp(node.report);
        } catch {
          errors.push({ node: id, message: `\`report\` is not a valid regex: ${node.report}` });
        }
      }
    }
    if (node.needs !== undefined && !Array.isArray(node.needs)) {
      errors.push({ node: id, message: "needs must be a list" });
      continue;
    }
    for (const dep of node.needs ?? []) {
      if (!(dep in graph.nodes)) errors.push({ node: id, message: `unknown dependency: ${dep}` });
      if (dep === id) errors.push({ node: id, message: "node depends on itself" });
    }
  }
  errors.push(...validateTeams(graph));
  const cycle = findCycle(graph);
  if (cycle) errors.push({ message: `cycle: ${cycle.join(" -> ")}` });
  return errors;
}

/** 사이클이 있으면 그 경로를, 없으면 null. 알 수 없는 의존은 무시한다. */
export function findCycle(graph: GraphSpec): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (id: string): string[] | null => {
    const s = state.get(id);
    if (s === "done") return null;
    if (s === "visiting") return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, "visiting");
    stack.push(id);
    for (const dep of graph.nodes[id]?.needs ?? []) {
      if (!(dep in graph.nodes)) continue;
      const found = visit(dep);
      if (found) return found;
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };

  for (const id of Object.keys(graph.nodes)) {
    const found = visit(id);
    if (found) return found;
  }
  return null;
}

/** 노드와 그 모든 하위 노드 id. */
export function descendants(graph: GraphSpec, roots: Iterable<string>): Set<string> {
  const children = new Map<string, string[]>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    for (const dep of node.needs ?? []) children.set(dep, [...(children.get(dep) ?? []), id]);
  }
  const out = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id) || !(id in graph.nodes)) continue;
    out.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return out;
}

/** glob에서 와일드카드 앞의 고정 경로. */
function staticPrefix(glob: string): string {
  const i = glob.search(/[*?[{]/);
  return (i < 0 ? glob : glob.slice(0, i)).replace(/^\.\//, "");
}

/** 두 glob이 같은 파일을 가리킬 수 있는가 (보수적 근사: 고정 경로가 서로의 접두사). */
export function globsOverlap(a: string, b: string): boolean {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}

const ISOLATIONS = ["shared", "worktree"];

function validateTeams(graph: GraphSpec): ValidationError[] {
  const errors: ValidationError[] = [];
  const teams = Object.entries(graph.teams ?? {});
  for (const [name, team] of teams) {
    if (!ID_PATTERN.test(name)) errors.push({ message: `invalid team name: ${name}` });
    if (team.runner !== undefined && team.runner !== HOST && !(team.runner in PRESET_RUNNERS) && !(team.runner in (graph.runners ?? {}))) {
      errors.push({ message: `team ${name}: unknown runner ${team.runner}` });
    }
    if (team.isolation !== undefined && !ISOLATIONS.includes(team.isolation)) {
      errors.push({ message: `team ${name}: isolation must be shared or worktree` });
    }
  }
  if (graph.org?.isolation !== undefined && !ISOLATIONS.includes(graph.org.isolation)) {
    errors.push({ message: "org.isolation must be shared or worktree" });
  }
  for (let i = 0; i < teams.length; i++) {
    for (let j = i + 1; j < teams.length; j++) {
      const [na, ta] = teams[i]!;
      const [nb, tb] = teams[j]!;
      for (const ga of ta.owns ?? []) {
        for (const gb of tb.owns ?? []) {
          if (globsOverlap(ga, gb)) errors.push({ message: `teams ${na} and ${nb} both own ${ga} / ${gb}` });
        }
      }
    }
  }
  return errors;
}

const PLACEHOLDER = /\{([A-Za-z_][\w-]*)\}/g;

/** {이름}을 vars 값으로 바꾼다. vars에 없는 이름은 그대로 둔다 (셸의 ${X}, JSON 등). */
export function fillVars(text: string, vars: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (m, name: string) => (name in vars ? vars[name]! : m));
}

function fillNode(node: NodeSpec, vars: Record<string, string>): NodeSpec {
  const f = (t: string) => fillVars(t, vars);
  const out: NodeSpec = { ...node };
  delete out.each;
  delete out.vars;
  if (out.run !== undefined) out.run = f(out.run);
  if (out.agent !== undefined) out.agent = f(out.agent);
  if (out.cwd !== undefined) out.cwd = f(out.cwd);
  if (out.inputs) out.inputs = out.inputs.map(f);
  if (out.needs) out.needs = out.needs.map(f);
  if (out.fixes !== undefined) out.fixes = Array.isArray(out.fixes) ? out.fixes.map(f) : f(out.fixes);
  if (out.env) out.env = Object.fromEntries(Object.entries(out.env).map(([k, v]) => [k, f(v)]));
  return out;
}

/**
 * vars와 each를 푼다: each 항목마다 노드를 만들고, 템플릿 id를 가리키는 needs/fixes는 만든 노드 전부로 바꾼다.
 * 결과 그래프에는 vars/each가 남지 않는다 (msh export도 풀린 노드를 쓴다).
 */
export function expandTemplates(graph: GraphSpec): { graph: GraphSpec; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  const nodes: Record<string, NodeSpec> = {};
  const instances = new Map<string, string[]>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!node || typeof node !== "object") {
      nodes[id] = node;
      continue;
    }
    const base = node.vars ?? {};
    if (node.vars !== undefined && (typeof node.vars !== "object" || Array.isArray(node.vars) || Object.values(node.vars).some((v) => typeof v !== "string"))) {
      errors.push({ node: id, message: "`vars` must be a map of strings" });
      continue;
    }
    if (node.each === undefined) {
      nodes[id] = node.vars ? fillNode(node, { ...base, id }) : node;
      continue;
    }
    if (!Array.isArray(node.each) || node.each.length === 0 || node.each.some((e) => !e || typeof e !== "object" || Object.values(e).some((v) => typeof v !== "string"))) {
      errors.push({ node: id, message: "`each` must be a non-empty list of maps of strings" });
      continue;
    }
    const made: string[] = [];
    for (const entry of node.each) {
      const vars = { ...base, ...entry };
      const nid = fillVars(id, vars);
      if (nid === id) {
        errors.push({ node: id, message: "a node with `each` needs a {name} in its id, e.g. research-{tool}" });
        break;
      }
      if (nid in nodes || (nid !== id && nid in graph.nodes)) errors.push({ node: nid, message: `duplicate node id from \`each\` of ${id}` });
      nodes[nid] = fillNode(node, { ...vars, id: nid });
      made.push(nid);
    }
    instances.set(id, made);
  }
  const spread = (ids: string[]) => ids.flatMap((d) => instances.get(d) ?? [d]);
  for (const node of Object.values(nodes)) {
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node.needs)) node.needs = [...new Set(spread(node.needs))];
    if (node.fixes !== undefined) node.fixes = spread(Array.isArray(node.fixes) ? node.fixes : [node.fixes]);
  }
  return { graph: { ...graph, nodes }, errors };
}

function upstreamOf(graph: GraphSpec, id: string): Set<string> {
  const seen = new Set<string>();
  const walk = (n: string) => {
    for (const d of graph.nodes[n]?.needs ?? []) if (!seen.has(d)) (seen.add(d), walk(d));
  };
  walk(id);
  return seen;
}

/** review: <role>이 붙은 노드마다 <id>-review 노드를 추가한다 (이미 있으면 그대로). */
export function expandReviews(graph: GraphSpec): GraphSpec {
  const nodes = { ...graph.nodes };
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!node.review || node.agent === undefined) continue;
    const rid = `${id}-review`;
    if (rid in nodes) continue;
    nodes[rid] = {
      agent:
        `Review the change made by node "${id}" (${node.team ? `team ${node.team}` : "the lead"}) as a ${node.review}. ` +
        `Its task was: ${node.agent}\n` +
        "Look at the files it changed (git diff). If it is acceptable, finish with a short review. " +
        "If it must change, fail this node with the concrete problems so the lead can send it back.",
      needs: [id],
      role: node.review,
      reviewOf: id,
    };
  }
  return { ...graph, nodes };
}
