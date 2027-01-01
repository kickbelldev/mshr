import { MAX_AGE } from "./max-age.js";
import { MODEL_TIERS } from "./model.js";
import { OPTION_LIMIT, OPTIONS_MAX } from "./options.js";
import { HOST, PRESET_RUNNERS } from "./runners.js";
import { SKILL_REF } from "./skill-files.js";
import type { Budget, Condition, DynamicEach, GraphSpec, NodeSpec, OrgLimits, RunnerSpec, TeamSpec } from "./types.js";

/**
 * 그래프 파일의 모양: 어떤 필드가 있고 값이 어떻게 생겼는가. msh plan이 아는 필드(graph.ts)와
 * 편집기가 읽는 JSON Schema(docs/graph.schema.json)가 모두 이 표에서 나온다.
 * 다른 노드를 가리키는 값이 맞는지, 순환이 있는지처럼 그래프 전체를 봐야 아는 것은 graph.ts의 validateGraph만 본다.
 *
 * 편집기들이 두루 읽는 draft-07로 적는다. 설명은 자동완성과 도움말에 보이므로 짧은 영어로 쓴다.
 */
type Schema = Record<string, unknown>;

/** 노드, 팀의 이름. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const ISOLATIONS = ["shared", "worktree"] as const;
export const FINGERPRINTS = ["log", "exit"] as const;

/** 엔진이 붙이는 필드. msh export가 쓴 파일에 있을 수 있어 받지만, 손으로 쓰라고 권하지 않는다. */
const ENGINE_FIELDS = ["reviewOf", "askedBy", "questionId", "askedSession", "askWaits"] as const satisfies (keyof NodeSpec)[];
type EngineField = (typeof ENGINE_FIELDS)[number];

const text = { type: "string" };
const said = { type: "string", pattern: "\\S" };
const choice = { ...said, maxLength: OPTION_LIMIT };
const flag = { type: "boolean" };
const texts = { type: "array", items: text };
const textMap = { type: "object", additionalProperties: text };
const count = { type: "integer", minimum: 1 };
const amount = { type: "number", exclusiveMinimum: 0 };
/** 정해진 말을 먼저 권하고, 그 밖의 이름도 받는다. */
const suggest = (names: readonly string[], other: Schema = said) => ({ anyOf: [{ enum: names }, other] });
/** 맵이면 fields, 아니면 other. anyOf로 적으면 맵 안의 잘못을 편집기가 "맵이 아니어야 한다"고 말한다. */
const orMap = (other: Schema, fields: Schema) => ({ if: { type: "object" }, then: fields, else: other });
const runnerName = suggest([HOST, ...Object.keys(PRESET_RUNNERS)]);
const map = <T>(properties: Record<keyof T, Schema>, more: Schema = {}): Schema => ({ type: "object", properties, additionalProperties: false, ...more });

const dynamicEach = map<DynamicEach>({
  from: { ...said, description: "The node whose result holds the list. It must declare `result`." },
  path: { ...text, description: "Where the list is in the result, separated by dots, for example `data.items`. Without it, the result itself is the list." },
}, { required: ["from"] });

const condition = map<Condition>({
  from: { ...said, description: "The node whose result to look at. It must be in `needs` and declare `result` or `options`." },
  path: { ...text, description: "Where the value is in the result, separated by dots. Without it, the whole result." },
  equals: { description: "Run only if the value is equal to this." },
  notEquals: { description: "Run only if the value is different from this." },
  in: { type: "array", description: "Run only if the value is one of these." },
  truthy: { ...flag, description: "Run only if the value isn't empty, 0 or false. This is the default without another comparison." },
}, { required: ["from"] });

const nodeFields: Record<Exclude<keyof NodeSpec, EngineField>, Schema> = {
  run: { ...text, description: "A shell command. msh runs it directly." },
  agent: { ...text, description: "Instructions for an agent." },
  approve: { ...said, description: "What to ask the user. Later nodes wait until the user approves." },
  options: {
    ...orMap({ type: "array", items: choice, minItems: 2, maxItems: OPTIONS_MAX, uniqueItems: true }, { propertyNames: { pattern: "\\S" }, additionalProperties: choice, minProperties: 2, maxProperties: OPTIONS_MAX }),
    description: "Choices for an approval node: a list, or a map of value → what the user sees. The user has to pick one to approve, and its value becomes the node's result, which `when` can read.",
  },
  recommend: { ...said, description: "The value of the one of `options` you suggest." },
  title: { ...text, description: "A short name shown in the map in place of the id." },
  needs: { ...texts, description: "Nodes that must finish first. List only real dependencies." },
  inputs: { ...texts, description: "Globs of the files that affect the result. A run node is cached only if it has `inputs` or follows an approval; use `[]` if it depends only on its `needs`." },
  outputs: { ...texts, minItems: 1, description: "Globs of the files this node produces, for example `dist/**`. The node fails if none of them appear." },
  cwd: { ...text, description: "Folder to run in, relative to the project root." },
  env: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] }, description: "Extra environment variables." },
  envInputs: { type: "array", items: { type: "string", pattern: "^[^=\\x00]+$" }, description: "Names of outside environment variables that affect the result, for example `NODE_ENV`. The node runs again when a value changes." },
  timeout: { ...amount, description: "Time limit for a run node, in seconds." },
  fingerprint: { enum: FINGERPRINTS, description: "What later nodes compare for caching: `log` (default) is the whole output, `exit` only the exit code. Use `exit` when the output differs every time." },
  report: { ...text, description: "Regular expression that picks the lines to put in the summary, for example `PASS|FAIL`." },
  retries: { type: "integer", minimum: 0, description: "How many times to run again after a failure. Default 0, or 2 with `fixes`." },
  fixes: { anyOf: [said, texts], description: "When this node fails, run these upstream nodes again with its output attached as a note." },
  optional: { ...flag, description: "A failure doesn't block later nodes." },
  each: {
    ...orMap({ type: "array", minItems: 1, items: { ...textMap, minProperties: 1 } }, dynamicEach),
    description: "Creates one node per item: a list of maps, or `{ from, path }` to expand a list in another node's result during the run. The node id must contain a `{name}`.",
  },
  vars: { ...textMap, description: "Replaces `{name}` in instructions, commands, `options`, `inputs`, `needs` and `fixes`." },
  result: {
    ...orMap(text, { $ref: "#/definitions/resultSchema" }),
    description: "The JSON result this node leaves behind: a JSON Schema (2020-12) that msh checks it against, or text that only describes it.",
  },
  when: { ...condition, description: "Run only if this is true. Otherwise the node is skipped. For example `{ from: judge, path: verdict, equals: needs-work }`." },
  planner: { ...flag, description: "The result is a change to the graph, `{ \"ops\": [...] }`, that msh applies when the node finishes." },
  runner: { ...runnerName, description: "Who handles an agent node: `claude`, `codex` or a name from `runners` starts a headless agent, `host` hands it to the host agent." },
  model: { ...suggest(MODEL_TIERS), description: "Model for an agent node: `fast`, `default`, `deep` or a model name." },
  web: { ...flag, description: "Let this agent node look things up on the web when `claude` or `codex` runs it. Your own runner gets `$MSHR_WEB`." },
  maxAge: { type: "string", pattern: MAX_AGE.source, description: "How long the result of this agent node stays good, for example `12h` or `7d`. Once a run has finished, the next run looks again if the result is older." },
  skills: { type: "array", items: { type: "string", pattern: SKILL_REF.source }, uniqueItems: true, description: "Skills to give this agent node, by the names `msh skills` lists." },
  team: { ...said, description: "The team responsible for this node, from `teams`." },
  role: { ...text, description: "The role this agent node needs, such as `frontend`." },
  review: { ...text, description: "Adds a node where a member of another team with this role reviews the work." },
};

/** 승인 노드가 받는 필드. optional은 거절해도 아래로 넘어가게 하므로 받지 않는다. */
export const APPROVAL_FIELDS: ReadonlySet<string> = new Set(["approve", "options", "recommend", "title", "needs", "inputs", "when", "fixes", "each", "vars"] satisfies (keyof NodeSpec)[]);
/** 명령을 실행하는 노드가 받지 않는 필드. */
const NOT_FOR_RUN = ["agent", "approve", "options", "recommend", "runner", "team", "role", "review", "model", "web", "maxAge", "skills"] satisfies (keyof NodeSpec)[];

const forbid = (fields: string[]) => ({ properties: Object.fromEntries(fields.map((field) => [field, false])) });

const node: Schema = {
  type: "object",
  properties: nodeFields,
  patternProperties: { [`^(?:${ENGINE_FIELDS.join("|")})$`]: true },
  additionalProperties: false,
  // 둘을 함께 적은 것은 아래 allOf가 그 필드에 표시한다.
  anyOf: [{ required: ["run"] }, { required: ["agent"] }, { required: ["approve"] }],
  allOf: [
    { if: { required: ["run"] }, then: forbid(NOT_FOR_RUN) },
    { if: { required: ["agent"] }, then: forbid(["options", "recommend"]) },
    { if: { required: ["recommend"] }, then: { required: ["options"] } },
    { if: { required: ["approve"] }, then: forbid(Object.keys(nodeFields).filter((field) => !APPROVAL_FIELDS.has(field))) },
  ],
};

/** {이름}이 든 노드 id. has는 id에 꼭 있어야 하는 글자. */
const templateId = (name: string, has: string) => `^(?=.*${has})(?:[a-z0-9]|\\{${name}\\})(?:[a-z0-9_-]|\\{${name}\\})*$`;
const each = (more: Schema = {}): Schema => ({ allOf: [{ $ref: "#/definitions/node" }, { required: ["each"], ...more }] });

/** 안쪽 스키마 자리에는 true와 false도 온다. */
const inner = orMap(flag, { $ref: "#/definitions/resultSchema" });
const inners = { type: "array", items: inner };
const innerMap = { type: "object", additionalProperties: inner };
const size = { type: "integer", minimum: 0 };
const JSON_TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];

/** result에 적는 JSON Schema(2020-12)의 키워드. 확인하는 것은 result-schema.ts이고, 여기는 편집기가 권하고 잘못 쓴 이름을 알아채는 데 쓴다. */
const resultKeywords: Record<string, Schema | true> = {
  type: { anyOf: [{ enum: JSON_TYPES }, { type: "array", items: { enum: JSON_TYPES }, minItems: 1, uniqueItems: true }], description: "What kind of value this is." },
  description: { ...text, description: "What this value is. The agent reads it." },
  properties: { ...innerMap, description: "The fields of an object. Also list the ones you need in `required`." },
  required: { ...texts, uniqueItems: true, description: "The fields that must be there. A field that isn't listed here may be missing." },
  additionalProperties: { ...inner, description: "The schema for fields that aren't in `properties`, or `false` to refuse them." },
  items: { ...inner, description: "The schema for each item of an array." },
  enum: { type: "array", minItems: 1, description: "The values this can be." },
  const: { description: "The only value this can be." },
  title: text, $comment: text, format: text, default: true, examples: { type: "array" },
  pattern: text, minLength: size, maxLength: size,
  minimum: { type: "number" }, maximum: { type: "number" }, exclusiveMinimum: { type: "number" }, exclusiveMaximum: { type: "number" }, multipleOf: amount,
  minItems: size, maxItems: size, uniqueItems: flag, prefixItems: { ...inners, minItems: 1 }, contains: inner, minContains: size, maxContains: size, unevaluatedItems: inner,
  minProperties: size, maxProperties: size, propertyNames: inner, patternProperties: innerMap, unevaluatedProperties: inner,
  dependentRequired: { type: "object", additionalProperties: texts }, dependentSchemas: innerMap,
  allOf: { ...inners, minItems: 1 }, anyOf: { ...inners, minItems: 1 }, oneOf: { ...inners, minItems: 1 }, not: inner, if: inner, then: inner, else: inner,
  $schema: text, $id: text, $anchor: text, $ref: text, $defs: innerMap, definitions: innerMap, $dynamicAnchor: text, $dynamicRef: text, $vocabulary: { type: "object" },
  deprecated: flag, readOnly: flag, writeOnly: flag, contentMediaType: text, contentEncoding: text, contentSchema: inner,
};

const teamFields = map<TeamSpec>({
  owns: { ...texts, description: "Globs of the files this team is responsible for. Teams can't overlap." },
  runner: { ...runnerName, description: "Runner for this team's nodes, instead of interactive members." },
  isolation: { enum: ISOLATIONS, description: "Overrides `org.isolation` for this team." },
  description: { ...text, description: "What this team does." },
});

const orgFields = map<OrgLimits>({
  maxMembers: { ...count, description: "Most members in total. Default 8." },
  maxPerTeam: { ...count, description: "Most members in one team. Default 4." },
  isolation: { enum: ISOLATIONS, description: "`shared` (default): everyone works in the project folder. `worktree`: each member works in a Git worktree." },
  share: { ...texts, description: "Paths to link into each worktree. Default `node_modules`." },
});

const runnerFields = map<RunnerSpec>({
  command: { ...said, description: "The command that starts the agent. The prompt arrives on stdin and in `$MSHR_PROMPT_FILE`." },
  max: { ...count, description: "How many run at once. Default 3." },
}, { required: ["command"] });

const budgetFields = map<Budget>({
  usd: { ...amount, description: "Most to spend, in US dollars." },
  agentRuns: { ...amount, description: "Most agent runs, including retries." },
}, { anyOf: [{ required: ["usd"] }, { required: ["agentRuns"] }] });

/** 엔진이 실행하며 그래프에 적어 두는 것. 파일에는 쓸 수 없고, msh export도 빼고 쓴다. */
export const ENGINE_GRAPH_FIELDS = ["templates", "planned"] as const satisfies (keyof GraphSpec)[];

const graphFields: Record<Exclude<keyof GraphSpec, (typeof ENGINE_GRAPH_FIELDS)[number]>, Schema> = {
  version: { type: "integer", enum: [1], description: "Always 1." },
  title: { ...said, description: "One line that says what was asked for. It names the run in the list of runs and on the map." },
  runner: { ...runnerName, description: "Default runner for agent nodes. Without it, `host`." },
  budget: { ...budgetFields, description: "Limit on headless agent runs since the last plan. When it is reached, msh starts no more of them." },
  runners: { type: "object", additionalProperties: orMap(said, runnerFields), description: "Runner name → a command, or `{ command, max }`." },
  teams: { type: "object", patternProperties: { [ID_PATTERN.source]: teamFields }, additionalProperties: false, description: "Team name → what the team is responsible for." },
  org: { ...orgFields, description: "Limits for teams." },
  nodes: {
    type: "object",
    patternProperties: {
      [ID_PATTERN.source]: { $ref: "#/definitions/node" },
      [templateId("[a-z_][a-z0-9_-]*", "\\{")]: each(),
      // 실행 중에 펼치는 노드(each.from)의 {이름}에는 대문자를 쓸 수 없다.
      [templateId("[A-Za-z_][A-Za-z0-9_-]*", "[A-Z]")]: each({ properties: { each: { type: "array" } } }),
    },
    additionalProperties: false,
    description: "Node id → node. Each node has exactly one of `run`, `agent` and `approve`. Ids use lowercase letters, digits, `-` and `_`.",
  },
};

/** 필드 이름이 정해진 맵마다, msh가 아는 이름. */
const KNOWN = {
  graph: [...Object.keys(graphFields), ...ENGINE_GRAPH_FIELDS, "$schema"],
  budget: Object.keys(budgetFields.properties!),
  org: Object.keys(orgFields.properties!),
  team: Object.keys(teamFields.properties!),
  runner: Object.keys(runnerFields.properties!),
  node: [...Object.keys(nodeFields), ...ENGINE_FIELDS],
  when: Object.keys(condition.properties!),
  each: Object.keys(dynamicEach.properties!),
};
export type FieldPlace = keyof typeof KNOWN;

/** 그래프 파일의 이 자리에 쓸 수 있는 필드인가. 맨 위의 x-는 YAML 앵커를 두는 자리라 받는다. */
export const isField = (place: FieldPlace, key: string): boolean => KNOWN[place].includes(key) || (place === "graph" && key.startsWith("x-"));

export const GRAPH_SCHEMA_URL = "https://raw.githubusercontent.com/kickbelldev/mshr/main/docs/graph.schema.json";

/** 편집기가 mshr.yaml을 쓰는 동안 읽는 JSON Schema. */
export const graphSchema: Schema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: GRAPH_SCHEMA_URL,
  title: "mshr graph file",
  description: "The task graph msh runs (mshr.yaml). Reference: https://github.com/kickbelldev/mshr/blob/main/docs/graph-file.md",
  type: "object",
  properties: { $schema: { type: "string", description: "Where this schema is. Only editors read it." }, ...graphFields },
  // x-로 시작하는 자리에는 YAML 앵커로 나눠 쓸 값을 둘 수 있다. msh는 읽지 않는다.
  patternProperties: { "^x-": true },
  additionalProperties: false,
  required: ["version", "nodes"],
  definitions: {
    node,
    resultSchema: { type: "object", properties: resultKeywords, additionalProperties: false },
  },
};
