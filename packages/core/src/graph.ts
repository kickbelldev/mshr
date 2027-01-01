import { APPROVAL_FIELDS, ENGINE_GRAPH_FIELDS, FINGERPRINTS, ID_PATTERN, ISOLATIONS, isField, type FieldPlace } from "./graph-schema.js";
import { MAX_AGE } from "./max-age.js";
import { optionsProblem, readableResult } from "./options.js";
import { undeclaredVars } from "./run-env.js";
import { looseFields, pathProblem, schemaError } from "./result-schema.js";
import { HOST, resolveRunner, webRefused } from "./runners.js";
import { SKILL_REF } from "./skill-files.js";
import { shellQuote } from "./terminal.js";
import type { DynamicEach, GraphSpec, NodeKind, NodeSpec } from "./types.js";

export { descendants } from "./phase.js";

/** 실행 중에 펼칠 템플릿의 id: {이름}이 들어간다. */
const TEMPLATE_ID = /^[a-z0-9{][a-z0-9_{}-]*$/;

export function isDynamicEach(each: NodeSpec["each"]): each is DynamicEach {
  return !!each && !Array.isArray(each) && typeof each === "object" && typeof (each as DynamicEach).from === "string";
}

export interface ValidationError {
  node?: string;
  message: string;
}

export function nodeKind(node: NodeSpec): NodeKind {
  return node.approve !== undefined ? "approval" : node.run !== undefined ? "run" : "agent";
}

/** 그래프 구조를 검사한다. 오류가 없으면 빈 배열. */
export function validateGraph(graph: GraphSpec): ValidationError[] {
  const errors: ValidationError[] = [];
  if (graph.version !== 1) {
    errors.push({ message: `unsupported version: ${String(graph.version)}` });
  }
  if (graph.title !== undefined && (typeof graph.title !== "string" || graph.title.trim() === "")) {
    errors.push({ message: "`title` must be one line that says what was asked for" });
  }
  if (!graph.nodes || typeof graph.nodes !== "object") {
    errors.push({ message: "graph must have a `nodes` map" });
    return errors;
  }
  if (graph.runners !== undefined && (!graph.runners || typeof graph.runners !== "object" || Array.isArray(graph.runners))) {
    errors.push({ message: "runners must be a map" });
  }
  for (const [name, spec] of Object.entries(graph.runners ?? {})) {
    const command = typeof spec === "string" ? spec : spec?.command;
    if (typeof command !== "string" || !command.trim()) errors.push({ message: `runner ${name}: command must be a non-empty string` });
    if (typeof spec === "object" && spec?.max !== undefined && (!Number.isSafeInteger(spec.max) || spec.max < 1))
      errors.push({ message: `runner ${name}: max must be a positive integer` });
  }
  if (graph.runner !== undefined && graph.runner !== HOST && !resolveRunner(graph, graph.runner)) {
    errors.push({ message: `unknown runner: ${graph.runner} (graph default)` });
  }
  const ids = Object.keys(graph.nodes);
  for (const id of ids) {
    const node = graph.nodes[id]!;
    const dynamic = isDynamicEach(node.each);
    if (!(dynamic ? TEMPLATE_ID.test(id) && id.includes("{") : ID_PATTERN.test(id))) errors.push({ node: id, message: dynamic ? "a node with each.from needs an id like research-{tool}" : "invalid node id" });
    if (dynamic) {
      const each = node.each as DynamicEach;
      if (!(each.from in graph.nodes)) errors.push({ node: id, message: `each.from: unknown node ${each.from}` });
      if (each.path !== undefined && typeof each.path !== "string") errors.push({ node: id, message: "each.path must be a string like candidates or data.items" });
      else if (graph.nodes[each.from] && !readableResult(graph.nodes[each.from]!)) errors.push({ node: id, message: `each.from: ${each.from} must declare \`result\` (what JSON it hands over)` });
    }
    const hasRun = typeof node.run === "string";
    const hasAgent = typeof node.agent === "string";
    const hasApprove = typeof node.approve === "string";
    if ([hasRun, hasAgent, hasApprove].filter(Boolean).length !== 1) {
      errors.push({ node: id, message: "node must have exactly one of `run`, `agent` or `approve`" });
    }
    if (hasApprove) {
      if (node.approve!.trim() === "") errors.push({ node: id, message: "`approve` must be the question for the user" });
      const extra = Object.keys(node).filter((key) => isField("node", key) && !APPROVAL_FIELDS.has(key));
      if (extra.length) errors.push({ node: id, message: `an approval node does not take ${extra.map((key) => `\`${key}\``).join(", ")} (only ${[...APPROVAL_FIELDS].join(", ")})` });
    }
    const wrongOptions = optionsProblem(node);
    if (wrongOptions) errors.push({ node: id, message: wrongOptions });
    if (node.fingerprint !== undefined && !FINGERPRINTS.includes(node.fingerprint)) {
      errors.push({ node: id, message: "fingerprint must be `log` or `exit`" });
    }
    if (node.timeout !== undefined && !(typeof node.timeout === "number" && node.timeout > 0)) {
      errors.push({ node: id, message: "timeout must be a positive number of seconds" });
    }
    const runner = node.runner;
    if (node.runner !== undefined && hasRun) errors.push({ node: id, message: "`runner` only applies to agent nodes" });
    if (runner !== undefined && runner !== HOST && !resolveRunner(graph, runner)) {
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
        if (dynamic && typeof t === "string" && t.includes("{")) continue; // 펼칠 때 채워진다
        if (typeof t !== "string" || !(t in graph.nodes)) errors.push({ node: id, message: `fixes: unknown node ${String(t)}` });
        else if (!ancestors(graph, id).has(t)) errors.push({ node: id, message: `fixes: ${t} is not upstream of ${id}; a fix only helps if this node runs after it` });
      }
    }
    if (Array.isArray(node.each) || (node.vars !== undefined && !isDynamicEach(node.each))) errors.push({ node: id, message: "`each`/`vars` were not expanded (internal error)" });
    if (node.when !== undefined) {
      if (!node.when || typeof node.when !== "object" || typeof node.when.from !== "string") errors.push({ node: id, message: "`when` needs from: <node> (and path/equals/notEquals/in)" });
      else if (!(node.needs ?? []).includes(node.when.from)) errors.push({ node: id, message: `when.from ${node.when.from} must be in needs` });
      else if (graph.nodes[node.when.from] && !readableResult(graph.nodes[node.when.from]!) && !graph.nodes[node.when.from]!.planner)
        errors.push({ node: id, message: `when.from: ${node.when.from} must declare \`result\`, or \`options\` if it is an approval` });
    }
    if (node.outputs !== undefined && !(Array.isArray(node.outputs) && node.outputs.length > 0 && node.outputs.every((o) => typeof o === "string")))
      errors.push({ node: id, message: "`outputs` must be a non-empty list of file globs (relative to the project root)" });
    else if (node.outputs?.some(inState)) errors.push({ node: id, message: `\`outputs\` has ${node.outputs.filter(inState).join(", ")}, but msh does not look at files under .mshr/, so this node would fail. Put the file elsewhere, or hand the data to later nodes with \`result\`` });
    if (node.envInputs !== undefined && !(Array.isArray(node.envInputs) && node.envInputs.every((n) => typeof n === "string" && /^[^=\0]+$/.test(n))))
      errors.push({ node: id, message: "`envInputs` must be a list of environment variable names, without values" });
    if (node.optional !== undefined && typeof node.optional !== "boolean") errors.push({ node: id, message: "`optional` must be true or false" });
    if (node.model !== undefined && (typeof node.model !== "string" || node.model.trim() === "")) {
      errors.push({ node: id, message: "`model` must be fast, default, deep or a model name" });
    } else if (node.model !== undefined && node.agent === undefined) errors.push({ node: id, message: "`model` only applies to agent nodes" });
    if (node.web !== undefined && typeof node.web !== "boolean") errors.push({ node: id, message: "`web` must be true or false" });
    else if (node.web !== undefined && node.agent === undefined) errors.push({ node: id, message: "`web` only applies to agent nodes" });
    if (node.maxAge !== undefined && (typeof node.maxAge !== "string" || !MAX_AGE.test(node.maxAge))) errors.push({ node: id, message: "`maxAge` must be a number of minutes, hours or days, like 30m, 12h or 7d" });
    else if (node.maxAge !== undefined && node.agent === undefined) errors.push({ node: id, message: "`maxAge` only applies to agent nodes" });
    if (node.skills !== undefined) {
      if (!Array.isArray(node.skills) || !node.skills.every((s) => typeof s === "string" && SKILL_REF.test(s))) errors.push({ node: id, message: "`skills` must be a list of skill names (see msh skills list)" });
      else if (new Set(node.skills).size !== node.skills.length) errors.push({ node: id, message: "`skills` names the same skill twice" });
      else if (node.agent === undefined) errors.push({ node: id, message: "`skills` only applies to agent nodes" });
    }
    if (node.result !== undefined && typeof node.result !== "string") {
      const wrong = schemaError(node.result);
      if (wrong) errors.push({ node: id, message: `\`result\` ${wrong}` });
    }
    errors.push(...misreadResults(graph, node).map((message) => ({ node: id, message })));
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
      // 실행 중 템플릿의 {이름}이 든 needs는 펼칠 때 같은 항목의 노드로 채워진다 (예: test-{item} → fix-{item}).
      if (!(dep in graph.nodes) && !(dynamic && dep.includes("{"))) errors.push({ node: id, message: `unknown dependency: ${dep}` });
      if (dep === id) errors.push({ node: id, message: "node depends on itself" });
    }
  }
  if (graph.budget !== undefined) {
    const b = graph.budget;
    const bad = (v: unknown) => v !== undefined && !(typeof v === "number" && v > 0);
    if (!b || typeof b !== "object" || bad(b.usd) || bad(b.agentRuns) || (b.usd === undefined && b.agentRuns === undefined))
      errors.push({ message: "budget needs usd and/or agentRuns, as positive numbers (e.g. budget: { usd: 5, agentRuns: 30 })" });
  }
  errors.push(...validateTeams(graph));
  const cycle = findCycle(graph);
  if (cycle) errors.push({ message: `cycle: ${cycle.join(" -> ")}` });
  return errors;
}

/** 앞 노드가 JSON Schema로 적은 결과에 없는 자리나 나올 수 없는 값을 보는 each와 when. */
function misreadResults(graph: GraphSpec, node: NodeSpec): string[] {
  const out: string[] = [];
  const look = (field: string, from: string, path: unknown, want: Parameters<typeof pathProblem>[2]) => {
    const source = graph.nodes[from];
    if (!source || optionsProblem(source)) return;
    const schema = readableResult(source);
    if (!schema || typeof schema === "string" || schemaError(schema) || (path !== undefined && typeof path !== "string")) return;
    const wrong = pathProblem(schema, path, want);
    if (wrong) out.push(`${field}: ${from}: ${wrong}`);
  };
  if (isDynamicEach(node.each)) look("each", node.each.from, node.each.path, { list: true });
  const when = node.when;
  if (when && typeof when === "object" && typeof when.from === "string") {
    const values = "equals" in when ? [when.equals] : "notEquals" in when ? [when.notEquals] : Array.isArray(when.in) ? when.in : [];
    look("when", when.from, when.path, { values });
  }
  return out;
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

function validateTeams(graph: GraphSpec): ValidationError[] {
  const errors: ValidationError[] = [];
  const teams = Object.entries(graph.teams ?? {});
  for (const [name, team] of teams) {
    if (!ID_PATTERN.test(name)) errors.push({ message: `invalid team name: ${name}` });
    if (team.runner !== undefined && team.runner !== HOST && !resolveRunner(graph, team.runner)) {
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

/** id에 넣을 값: 소문자, 영숫자와 - _ 만. */
export function slugId(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

/** 템플릿 id와 항목으로 노드 id를 만든다. */
export function instanceId(template: string, vars: Record<string, string>): string {
  return fillVars(template, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, slugId(v)])));
}

/** 템플릿 노드 하나를 항목 하나로 채운다. */
export function instantiate(id: string, node: NodeSpec, entry: Record<string, string>): [string, NodeSpec] {
  const vars = { ...(node.vars ?? {}), ...entry };
  const nid = instanceId(id, vars);
  const filled = fillNode(node, { ...vars, id: nid });
  // 펼친 노드는 from을 기다리지 않는다: 자기 항목만 받으므로, from이 다시 돌아도 항목이 같으면 다시 돌지 않는다.
  if (isDynamicEach(node.each) && filled.needs) {
    const from = node.each.from;
    filled.needs = filled.needs.filter((d) => d !== from);
    if (filled.needs.length === 0) delete filled.needs;
  }
  return [nid, filled];
}

function fillNode(node: NodeSpec, vars: Record<string, string>): NodeSpec {
  const f = (t: string) => fillVars(t, vars);
  /** 아직 검사하지 않은 값: 글이 아니면 그대로 두어 validateGraph가 알린다. */
  const fill = (t: string) => (typeof t === "string" ? f(t) : t);
  const out: NodeSpec = { ...node };
  delete out.each;
  delete out.vars;
  // 명령에는 값이 셸 단어 하나로 들어간다 (앞 노드 결과의 값이 명령으로 해석되지 않게).
  if (out.run !== undefined) out.run = fillVars(out.run, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, shellQuote(v)])));
  if (out.agent !== undefined) out.agent = f(out.agent);
  if (out.approve !== undefined) out.approve = f(out.approve);
  if (Array.isArray(out.options)) out.options = out.options.map(fill);
  else if (out.options && typeof out.options === "object") out.options = Object.fromEntries(Object.entries(out.options).map(([value, text]) => [f(value), fill(text)]));
  if (typeof out.recommend === "string") out.recommend = f(out.recommend);
  if (out.cwd !== undefined) out.cwd = f(out.cwd);
  if (out.inputs) out.inputs = out.inputs.map(f);
  if (out.outputs) out.outputs = out.outputs.map(f);
  // 다른 노드를 가리키는 칸에는 id에 쓴 것과 같은 모양(slug)으로 넣는다.
  const ref = (t: string) => instanceId(t, vars);
  if (out.needs) out.needs = out.needs.map(ref);
  if (out.fixes !== undefined) out.fixes = Array.isArray(out.fixes) ? out.fixes.map(ref) : ref(out.fixes);
  if (out.when) out.when = { ...out.when, from: ref(out.when.from) };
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
  if (!graph?.nodes || typeof graph.nodes !== "object" || Array.isArray(graph.nodes)) {
    return { graph: { ...graph, nodes }, errors: [{ message: "graph must have a nodes map" }] };
  }
  for (const [id, written] of Object.entries(graph.nodes)) {
    if (!written || typeof written !== "object" || Array.isArray(written)) {
      errors.push({ node: id, message: "node must be a map" });
      continue;
    }
    let node = written;
    const invalidList = (["inputs", "envInputs", "needs", "outputs"] as const).find((key) => {
      const value = node[key];
      return value !== undefined && (!Array.isArray(value) || value.some((item) => typeof item !== "string"));
    });
    if (invalidList) {
      errors.push({ node: id, message: `${invalidList} must be a list of strings` });
      continue;
    }
    const notText = (["title", "cwd", "role", "review"] as const).find((key) => node[key] !== undefined && typeof node[key] !== "string");
    if (notText) {
      errors.push({ node: id, message: `\`${notText}\` must be text; put quotes around a number` });
      continue;
    }
    if (node.env !== undefined) {
      if (!node.env || typeof node.env !== "object" || Array.isArray(node.env) || Object.values(node.env).some((v) => !["string", "number", "boolean"].includes(typeof v))) {
        errors.push({ node: id, message: "`env` must be a map of names to values; write \"\" for an empty value" });
        continue;
      }
      // YAML은 PORT: 3000을 숫자로 읽는다. 환경 변수는 글자이므로 여기서 바꿔 두고, 뒤에서는 글자로만 다룬다.
      node = { ...node, env: Object.fromEntries(Object.entries(node.env).map(([k, v]) => [k, String(v)])) };
    }
    const base = node.vars ?? {};
    if (node.vars !== undefined && (!node.vars || typeof node.vars !== "object" || Array.isArray(node.vars) || Object.values(node.vars).some((v) => typeof v !== "string"))) {
      errors.push({ node: id, message: "`vars` must be a map of strings" });
      continue;
    }
    if (isDynamicEach(node.each)) {
      // 실행 중에 펼친다. from이 끝나야 하므로 needs에 넣어 둔다.
      const needs = Array.isArray(node.needs) ? node.needs : [];
      nodes[id] = { ...node, needs: needs.includes(node.each.from) ? needs : [...needs, node.each.from] };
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
      const nid = instanceId(id, vars);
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

/** 이 노드가 (직간접으로) 기다리는 노드. */
export function ancestors(graph: GraphSpec, id: string): Set<string> {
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

export interface PlanWarning {
  node?: string;
  message: string;
}

/**
 * 나누기 점검 (오류는 아니다). 한 단위는 따로 확인하고, 틀리면 그것만 다시 시킬 수 있는 결과물 하나다.
 * 그래서 지시문의 길이나 파일 수는 보지 않는다: 읽을 파일이나, 함께 맞아야 하는 코드와 테스트까지 세게 된다.
 * - 검사(run 노드)가 바로 뒤따르지 않는 agent 노드
 * - 따로 확인되는 결과물 여러 개를 한 번에 맡은 agent 노드 (separateParts)
 * - 따로 확인되지 않는 agent 노드들: 검사 하나가 여럿을 함께 본다
 * - 실패해도 되돌릴 곳이 없는 검사
 * - 서로의 덜 끝난 일 때문에 실패할 수 있는 검사 (sharedCommands)
 * - agent 노드가 여럿인데 한 번에 하나씩만 돌 수 있는 그래프
 */
/** msh의 기록 폴더 안을 가리키는 glob. 해시가 그 폴더를 빼므로(hash.ts) 파일이 있어도 없는 것으로 본다. */
const inState = (glob: string) => /^(\.\/)?\.mshr\//.test(glob);

const FILE_RE = /[\w.-]+\/[\w./-]*\.\w+|\b[\w-]+\.(?:ts|js|mjs|py|md|json|yaml|go|rs)\b/g;
/** 읽기만 하라는 파일과 테스트 파일은 빼고, 지시문이 바꾸라는 파일들. */
function filesToChange(text: string): Set<string> {
  const out = new Set<string>();
  for (const clause of text.split(/[.;:()\n]\s|[;()\n]/)) {
    if (/\b(do not|don't|never|only read|read-only|already|without (?:editing|changing|touching))\b/i.test(clause)) continue;
    for (const f of clause.match(FILE_RE) ?? []) if (!/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.\w+$/.test(f)) out.add(f);
  }
  return out;
}

/** 지시문이 근거로 읽으라는 파일 ("per SPEC.md", "based on docs/brief.md", "SPEC.md를 보고"). */
const READ_RE = [
  /\b(?:per|from|according to|based on|following|follow|read|see|using|described in|in line with)\s+(?:the\s+)?`?([\w./-]+\.\w+)/gi,
  /`?([\w./-]+\.\w+)`?\s*(?:을|를|의|에)?\s*(?:보고|따라|참고|읽고|기준으로|바탕으로)/g,
];
function filesToRead(text: string): Set<string> {
  const out = new Set<string>();
  for (const re of READ_RE) for (const m of text.matchAll(re)) if (/\.(md|txt|json|ya?ml|toml|csv|html|ts|js|mjs|py|go|rs|sql)$/i.test(m[1]!)) out.add(m[1]!.replace(/^\.\//, ""));
  return out;
}

/** glob이 경로에 맞는가 (**, *, ?만). */
export function globMatches(glob: string, path: string): boolean {
  const re = glob
    .replace(/^\.\//, "")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${re}$`).test(path);
}

/**
 * 무언가를 만들거나 바꾸라는 지시인가. 정리, 리뷰, 보고처럼 읽고 말하는 노드에는 검사를 붙일 것이 없다.
 * 바꿀 파일이 적혀 있거나, 만들고 고치는 동사가 있으면 바꾸는 노드로 본다.
 */
function changesThings(text: string): boolean {
  if (filesToChange(text).size > 0) return true;
  const said = text.split(/[.;:()\n]\s|[;()\n]/).filter((c) => !/\b(do not|don't|never|without)\b|지 ?마|지 ?말|금지/i.test(c)).join(" ");
  return /\b(fix|implement|write|edit|add|create|change|update|refactor|build|make|rename|remove|delete|port|migrate)\b|고쳐|고치|구현|작성|추가|수정|만들|바꿔|바꾸|변경|삭제|옮겨/i.test(said);
}

/** 이 노드가 확인하는 agent 노드들: 앞에서 가장 가까운 것만. 명령은 지나가고, 승인은 넘지 않는다. */
function agentsBefore(graph: GraphSpec, id: string): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (at: string) => {
    for (const dep of graph.nodes[at]?.needs ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      if (graph.nodes[dep]?.agent !== undefined) out.add(dep);
      else if (graph.nodes[dep]?.run !== undefined) walk(dep);
    }
  };
  walk(id);
  for (const a of [...out]) for (const earlier of ancestors(graph, a)) out.delete(earlier);
  return out;
}

const fewOf = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/** 한 agent 노드가 맡은 것 가운데 따로 확인되는 부분들. 없으면 undefined. */
function separateParts(graph: GraphSpec, id: string): string | undefined {
  // 저마다 다른 파일을 바꾸라는 목록. 한 결과물의 요구 사항을 적은 목록은 파일을 저마다 적지 않는다.
  const seen = new Set<string>();
  const items = (graph.nodes[id]!.agent ?? "").split(/^\s*(?:\d+[.)]|[-*])\s+/m).slice(1).filter((item) => {
    const read = filesToRead(item);
    const own = [...filesToChange(item)].filter((f) => !read.has(f) && !seen.has(f));
    for (const f of own) seen.add(f);
    return own.length > 0;
  });
  if (items.length >= 3) return `${items.length} listed items that each change their own file`;
  // 바로 뒤의 검사들이 서로 겹치지 않는 파일을 본다.
  const checks = Object.entries(graph.nodes).filter(([, n]) => n.run !== undefined && n.inputs?.length && (n.needs ?? []).includes(id));
  const apart = (a: string[], b: string[]) => !a.some((x) => b.some((y) => globMatches(x, y) || globMatches(y, x)));
  if (checks.length >= 2 && checks.every(([, a], i) => checks.slice(i + 1).every(([, b]) => apart(a.inputs!, b.inputs!)))) return `${fewOf(checks.map(([c]) => c))} check different files`;
  return undefined;
}

/** 무언가를 만든 agent 노드들을 확인하는 명령들. */
const checksOf = (graph: GraphSpec) =>
  Object.entries(graph.nodes)
    .filter(([, n]) => n.run !== undefined && !n.optional)
    .map(([id, node]) => {
      const after = [...agentsBefore(graph, id)].filter((a) => changesThings(graph.nodes[a]!.agent ?? ""));
      // 실행 중에 펼치는 템플릿은 아직 한 노드지만, 항목마다 펼쳐지지 않는 검사는 그 여럿을 함께 본다.
      const many = after.length > 1 || (!isDynamicEach(node.each) && after.some((a) => isDynamicEach(graph.nodes[a]!.each)));
      return { id, node, after, many };
    })
    .filter(({ after }) => after.length > 0);

/** 서로 기다리지 않는 agent 노드들 뒤에서 똑같은 명령을 돌리는 검사들. 먼저 끝난 쪽이 아직 안 끝난 쪽 때문에 실패한다. */
function sharedCommands(graph: GraphSpec): string[][] {
  const same = new Map<string, string[]>();
  for (const [id, n] of Object.entries(graph.nodes)) {
    if (n.run === undefined || agentsBefore(graph, id).size === 0) continue;
    const command = JSON.stringify([n.run, n.cwd ?? "", Object.entries(n.env ?? {}).sort()]);
    same.set(command, [...(same.get(command) ?? []), id]);
  }
  const out: string[][] = [];
  for (const [command, ids] of same) {
    const beside = ids.filter((a) => ids.some((b) => {
      if (a === b || ancestors(graph, a).has(b) || ancestors(graph, b).has(a)) return false;
      const [before, other] = [agentsBefore(graph, a), agentsBefore(graph, b)];
      return [...before].some((x) => !other.has(x)) && [...other].some((x) => !before.has(x));
    }));
    if (beside.length > 1) out.push(beside);
    // 실행 중에 펼치는 템플릿은 아직 한 노드지만, 항목마다 달라지는 것이 없으면 모두 같은 명령이 된다.
    else if (!/\{\w+\}/.test(command)) {
      const each = ids.filter((id) => isDynamicEach(graph.nodes[id]!.each) && [...agentsBefore(graph, id)].some((a) => isDynamicEach(graph.nodes[a]!.each)));
      if (each.length > 0) out.push(each);
    }
  }
  return out;
}

/** 이 자리에서 msh가 읽지 않는 필드를 어떻게 고칠지. */
function fieldHint(place: FieldPlace, key: string): string {
  if (isField(place, key + "s")) return `; did you mean ${key}s?`;
  return place === "graph" && isField("node", key) ? "; it only works inside a node" : "";
}

/** msh가 읽지 않는 필드. 그래프 맨 위부터 노드 안의 when과 each까지, 이름이 정해진 맵을 모두 본다. */
function unknownFields(graph: GraphSpec): PlanWarning[] {
  const out: PlanWarning[] = [];
  const look = (place: FieldPlace, value: unknown, name: string = place, node?: string) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    for (const key of Object.keys(value)) {
      if (!isField(place, key)) out.push({ ...(node === undefined ? {} : { node }), message: `unknown ${name} field: ${key}${fieldHint(place, key)}` });
    }
  };
  look("graph", graph);
  look("budget", graph.budget);
  look("org", graph.org);
  for (const [name, team] of Object.entries(graph.teams ?? {})) look("team", team, `teams.${name}`);
  for (const [name, runner] of Object.entries(graph.runners ?? {})) look("runner", runner, `runners.${name}`);
  for (const [id, node] of Object.entries(graph.nodes)) {
    look("node", node, "node", id);
    look("when", node.when, "when", id);
    look("each", node.each, "each", id);
  }
  return out;
}

export function planWarnings(graph: GraphSpec): PlanWarning[] {
  const out = unknownFields(graph);
  const nodes = graph.nodes;
  const agents = Object.entries(nodes).filter(([, n]) => n.agent !== undefined && !n.reviewOf && !n.planner && !n.askedBy);
  for (const [id, node] of agents) {
    const checked = Object.values(nodes).some((m) => m.run !== undefined && (m.needs ?? []).includes(id));
    if (!checked && !isDynamicEach(node.each) && changesThings(node.agent ?? "")) out.push({ node: id, message: "no check runs right after this agent node; add a run node (test, lint, format check) that needs it, ideally with fixes: " + id });
    const parts = separateParts(graph, id);
    if (parts) out.push({ node: id, message: `this agent node has parts that can be checked separately (${parts}); if they do not use each other's results and each is more than a minute of work, give each its own agent node and check, so they run in parallel and only the one that fails is redone. Otherwise keep them together. If the parts are only known later, add a node that lists them and use each: { from: ... }` });
  }
  const checks = checksOf(graph);
  const alone = new Set(checks.flatMap(({ after, many }) => (many ? [] : after)));
  for (const { id, after, many } of checks) {
    const together = after.filter((a) => !alone.has(a));
    if (many && (together.length > 1 || together.some((a) => isDynamicEach(nodes[a]!.each)))) out.push({ node: id, message: `this is the only check for ${fewOf(together)}; give each its own check with \`fixes\`, so only the one that fails is redone. If they only pass together, they are one piece of work: use one agent node` });
    for (const a of together) alone.add(a);
  }
  // 여럿을 함께 보는 검사는 어느 쪽 탓인지 모르므로, 하나만 보는 검사에만 되돌리라고 한다.
  // 되돌리는 검사를 이미 지나온 명령은 배포나 병합처럼 검사가 아닌 때가 많아 묻지 않는다.
  const sendsBack = (id: string, agent: string) => [nodes[id]?.fixes ?? []].flat().includes(agent);
  const stuck = checks.filter(({ id, after, many }) => !many && ![id, ...ancestors(graph, id)].some((c) => sendsBack(c, after[0]!)));
  if (stuck.length > 0) out.push({ message: `if ${fewOf(stuck.map((c) => c.id))} fail${stuck.length > 1 ? "" : "s"}, the run stops there until you send the work back; where the agent node before it can act on the output, add \`fixes\` to send it back right away (on ${stuck[0]!.id}, fixes: ${stuck[0]!.after[0]})` });
  for (const ids of sharedCommands(graph)) {
    out.push({ node: ids[0], message: `${ids.length > 1 ? `${fewOf(ids)} run the same command after different agent nodes` : "every item runs the same command"}, so a check can fail on another item's unfinished work; make each one check only its own item, and run the whole suite once after them` });
  }
  for (const [id, node] of Object.entries(nodes)) {
    const unseen = (node.inputs ?? []).filter(inState);
    if (unseen.length > 0) out.push({ node: id, message: `inputs has ${unseen.join(", ")}, but msh does not look at files under .mshr/, so a change there will not rerun this node. Put ${unseen.length > 1 ? "them" : "it"} elsewhere, or hand the data over with \`result\`` });
  }
  // 지시문이 읽으라는 파일(명세, 브리프)이 inputs에 없으면, 그 파일을 고쳐도 agent 노드는 캐시로 넘어간다.
  for (const [id, node] of agents) {
    if (isDynamicEach(node.each)) continue;
    const missing = [...filesToRead(node.agent ?? "")].filter((f) => !(node.inputs ?? []).some((g) => globMatches(g, f)));
    if (missing.length > 0) out.push({ node: id, message: `the instruction reads ${missing.join(", ")}, which is not in inputs; editing ${missing.length > 1 ? "them" : "it"} will not rerun this node (its cached result is reused). Add ${missing.length > 1 ? "them" : "it"} to inputs` });
  }
  for (const [id, node] of Object.entries(nodes)) {
    const loose = looseFields(node.result);
    if (loose.length > 0) out.push({ node: id, message: `the \`result\` schema has fields but no \`required\` (${loose.join(", ")}), so a result without them is accepted. Add \`required\` with the fields later nodes rely on` });
  }
  for (const [id, node] of Object.entries(nodes)) if (node.web && webRefused()) out.push({ node: id, message: "`web: true` has no effect: the user did not allow looking things up on the web for this work" });
  const lasting = agents.filter(([, n]) => n.web && n.maxAge === undefined).map(([id]) => id);
  if (lasting.length > 0 && !webRefused()) out.push({ node: lasting[0]!, message: `later runs reuse what ${fewOf(lasting)} found on the web, however old it is. If the answer changes over time, say how long it stays good, e.g. maxAge: 1d` });
  // 승인을 묻기 전에는 본 뒤에 파일이 바뀐 검사를 다시 한다. 무엇을 읽는지 적지 않은 검사는 낡았는지 알 수 없다.
  const held = (id: string) => [...ancestors(graph, id)].some((dep) => nodes[dep]?.approve !== undefined);
  for (const [id, node] of Object.entries(nodes)) {
    if (node.approve === undefined) continue;
    const blind = [...ancestors(graph, id)].filter((dep) => nodes[dep]?.run !== undefined && nodes[dep].inputs === undefined && !held(dep));
    if (blind.length > 0) out.push({ node: id, message: `${fewOf(blind)} ${blind.length > 1 ? "have" : "has"} no inputs, so if files change after ${blind.length > 1 ? "they pass" : "it passes"}, msh cannot tell and asks for this approval anyway. List the files ${blind.length > 1 ? "they read" : "it reads"} in inputs` });
  }
  // 캐시하는 명령이 읽는 바깥 변수가 envInputs에 없으면, 값이 바뀌어도 지난 성공을 다시 쓴다.
  for (const [id, node] of Object.entries(nodes)) {
    if (node.run === undefined || node.inputs === undefined) continue;
    const missing = undeclaredVars(node);
    if (missing.length > 0) out.push({ node: id, message: `the command reads ${missing.map((name) => `$${name}`).join(", ")}, which is not in envInputs; changing ${missing.length > 1 ? "them" : "it"} will not rerun this node (its cached result is reused). Add envInputs: [${missing.join(", ")}]` });
  }
  // 출력을 읽는 agent 노드 앞의 fingerprint: exit — 출력이 바뀌어도 종료 코드가 같으면 agent 노드가 캐시로 넘어간다.
  for (const [id, node] of Object.entries(nodes)) {
    if (node.run === undefined || node.fingerprint !== "exit") continue;
    const readers = agents.filter(([, n]) => (n.needs ?? []).includes(id)).map(([a]) => a);
    if (readers.length > 0) out.push({ node: id, message: `fingerprint: exit hides this node's output from ${readers.join(", ")}, which read it: they will not rerun when the output changes but the exit code does not. Drop fingerprint here.` });
  }
  // agent 노드가 모두 한 줄로 이어져 있으면 동시에 돌 것이 없고, 작업자마다 새로 시작하고 다시 읽는 시간만 는다(bench/README.md). 실행 중에 펼치는 each는 항목마다 노드가 생겨 나란히 돈다.
  // 사이에 승인이 있거나 서로 다른 모델이나 팀에게 맡긴 것은 나눈 까닭이 따로 있다.
  const meant = Object.values(nodes).some((n) => n.approve !== undefined) || new Set(agents.map(([, n]) => JSON.stringify([n.runner, n.model, n.team, n.role]))).size > 1;
  if (agents.length >= 2 && !meant && !agents.some(([, n]) => isDynamicEach(n.each))) {
    const above = new Map(agents.map(([id]) => [id, ancestors(graph, id)]));
    const ordered = agents.every(([a], i) => agents.slice(i + 1).every(([b]) => above.get(a)!.has(b) || above.get(b)!.has(a)));
    if (ordered) out.push({ message: `the ${agents.length} agent nodes can only run one at a time, so this takes longer than one agent doing all of it: each worker starts anew and reads everything again. If parts do not need each other's results, take out the needs between them. Otherwise make them one agent node, and keep a separate one only for a part that its own check can send back, or a review of mistakes no check would catch` });
  }
  return out;
}

/** 템플릿과 리뷰 노드를 펼친 최종 그래프를 검증한다. */
export function preparePlan(spec: GraphSpec, strict = false) {
  const expanded = expandTemplates(spec);
  const graph = expandReviews(expanded.graph);
  const errors = expanded.errors.length > 0 ? expanded.errors : validateGraph(graph);
  for (const key of ENGINE_GRAPH_FIELDS) if (graph[key] !== undefined) errors.push({ message: `\`${key}\` is where msh keeps its own records; take it out of the graph file` });
  if (strict && !errors.length) errors.push(...unknownFields(graph));
  return { graph, errors };
}
