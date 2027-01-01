import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { graphSchema } from "./graph-schema.js";
import { preparePlan } from "./graph.js";
import type { GraphSpec } from "./types.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(root + path, "utf8");

const editor = new Ajv({ strict: true, strictTypes: false, strictRequired: false }).compile(graphSchema);
const draws = (graph: unknown) => !editor(graph);
/** msh plan --strict가 받지 않는가. */
const refuses = (graph: unknown) => preparePlan(structuredClone(graph) as GraphSpec, true).errors.length > 0;

/** 어떤 필드에든 넣어 보는 값들. */
const VALUES: Record<string, unknown> = {
  text: "x", empty: "", blank: "  ", number: 3, zero: 0, negative: -1, fraction: 1.5, yes: true, no: false, nothing: null,
  list: [], texts: ["a"], two: ["a", "x"], twice: ["a", "a"], numbers: [3], maps: [{ t: "b" }], emptyMaps: [{}], map: {}, textMap: { a: "b" }, twoMap: { a: "b", x: "b" }, blankKey: { " ": "b", x: "b" }, numberMap: { a: 1 }, from: { from: "a" }, fromNumber: { from: 1 },
};

/** VALUES의 x와 a가 노드, 팀, 러너를 가리키는 그래프. 이름이 정말 있는지는 msh plan만 알므로 여기서 갈리지 않게 한다. */
const around = { a: { run: "true", result: "a list" }, x: { agent: "hi", needs: ["a"], result: "a list" } };
const withNode = (node: object, id = "n") => ({ version: 1, runners: { x: "run" }, teams: { x: {} }, nodes: { ...around, [id]: { needs: ["a", "x"], ...node } } });
const withGraph = (fields: object) => ({ version: 1, runners: { x: "run" }, nodes: around, ...fields });

/** 자리마다 VALUES를 하나씩 넣은 그래프. */
const PLACES: Record<string, (value: unknown) => unknown> = {
  ...Object.fromEntries(["title", "run", "needs", "inputs", "outputs", "cwd", "env", "envInputs", "timeout", "fingerprint", "report", "retries", "fixes", "optional", "vars", "result", "when", "planner", "runner", "model", "web", "skills", "team", "role", "review", "options", "recommend", "typo"]
    .map((field) => [`run node: ${field}`, (value: unknown) => withNode({ run: "true", [field]: value })])),
  ...Object.fromEntries(["agent", "outputs", "timeout", "retries", "optional", "result", "planner", "runner", "model", "web", "skills", "team", "role", "review", "options", "recommend"]
    .map((field) => [`agent node: ${field}`, (value: unknown) => withNode({ agent: "do", [field]: value })])),
  ...Object.fromEntries(["approve", "options", "title", "needs", "inputs", "fixes", "optional", "run", "agent", "result", "retries", "cwd", "env", "vars", "planner", "timeout"]
    .map((field) => [`approval node: ${field}`, (value: unknown) => withNode({ approve: "ok?", [field]: value })])),
  "approval node: recommend": (value) => withNode({ approve: "ok?", options: ["x", "y"], recommend: value }),
  "approval node: recommend alone": (value) => withNode({ approve: "ok?", recommend: value }),
  "approval node: an option": (value) => withNode({ approve: "ok?", options: ["y", value] }),
  "approval node: an option in a map": (value) => withNode({ approve: "ok?", options: { y: "b", z: value } }),
  "node": (value) => ({ version: 1, nodes: { n: value } }),
  "each": (value) => withNode({ run: "true", each: value }, "n-{t}"),
  "each.path": (value) => withNode({ run: "true", each: { from: "a", path: value } }, "n-{t}"),
  ...Object.fromEntries(["from", "path", "equals", "in", "truthy", "typo"].map((field) => [`when.${field}`, (value: unknown) => withNode({ run: "true", when: { from: "a", [field]: value } })])),
  ...Object.fromEntries(["from", "path", "typo"].map((field) => [`each.from: ${field}`, (value: unknown) => withNode({ run: "true", each: { from: "a", [field]: value } }, "n-{t}")])),
  ...Object.fromEntries(["version", "title", "runner", "budget", "runners", "teams", "org", "nodes", "templates", "planned", "vars", "typo"].map((field) => [`graph: ${field}`, (value: unknown) => withGraph({ [field]: value })])),
  ...Object.fromEntries(["usd", "agentRuns", "typo"].map((field) => [`budget.${field}`, (value: unknown) => withGraph({ budget: { usd: 1, [field]: value } })])),
  ...Object.fromEntries(["command", "max", "typo"].map((field) => [`runners.r.${field}`, (value: unknown) => withGraph({ runners: { x: "run", r: { command: "run", [field]: value } } })])),
  ...Object.fromEntries(["owns", "runner", "isolation", "description", "typo"].map((field) => [`teams.t.${field}`, (value: unknown) => withGraph({ teams: { t: { [field]: value } } })])),
  ...Object.fromEntries(["maxMembers", "maxPerTeam", "isolation", "share", "typo"].map((field) => [`org.${field}`, (value: unknown) => withGraph({ org: { [field]: value } })])),
};

/** msh plan이 값을 보지 않는 자리. 편집기는 문서에 적힌 모양이 아니면 알려 준다. */
const UNCHECKED = /: (planner|teams|org)$|^each\.path$|^when\.(path|in|truthy)$|^teams\.t\.(owns|description)$|^org\.(maxMembers|maxPerTeam|share)$/;
// 그래프 규칙을 바꾸고 graph-schema.ts를 그대로 두면 여기서 걸린다.
describe("graph file schema", () => {
  it.each(Object.keys(PLACES))("marks what msh plan refuses, and nothing it takes: %s", (place) => {
    const differ = (from: (graph: unknown) => boolean, to: (graph: unknown) => boolean) =>
      Object.keys(VALUES).filter((name) => { const graph = PLACES[place]!(VALUES[name]); return from(graph) && !to(graph); }).map((name) => `${place} ${name}`);
    expect(differ(refuses, draws)).toEqual([]);
    if (!UNCHECKED.test(place)) expect(differ(draws, refuses)).toEqual([]);
  });

  it.each([
    "b", "a-b_c", "1", "A", "-a", "a b", "a.b", "가",
    "n-{t}", "{t}", "{t}-n", "n-{toolName}", "N-{t}", "n-{}", "n-{t", "n-t}",
  ])("takes the same node ids as msh plan: %s", (id) => {
    const list = { each: [{ t: "one", toolName: "two" }] };
    // 짝이 안 맞는 {}는 each.from에서 msh plan이 놓치고, 펼칠 때 실패한다.
    const each = !id.includes("{") ? [{}] : /\{\w+\}/.test(id) ? [list, { each: { from: "a" } }] : [list];
    for (const more of each) {
      const graph = withNode({ run: "true", ...more }, id);
      expect([id, more, draws(graph)]).toEqual([id, more, refuses(graph)]);
    }
  });

  it("takes vars on an approval node, also when its list comes from a result", () => {
    const vars = { approve: "Ship {t} to {place}?", vars: { place: "production" } };
    for (const graph of [withNode(vars), withNode({ ...vars, each: [{ t: "one" }] }, "n-{t}"), withNode({ ...vars, each: { from: "a" } }, "n-{t}")]) {
      expect([draws(graph), refuses(graph)]).toEqual([false, false]);
    }
  });

  it.each([["a"], [..."abcdef"], [..."abcdefg"], ["a", "x".repeat(300)], ["a", "x".repeat(301)], { a: "b" }, { a: "x".repeat(301), b: "c" }, Object.fromEntries([..."abcdefg"].map((name) => [name, name]))])("limits the options of an approval like msh plan: %j", (options) => {
    const graph = withNode({ approve: "ok?", options });
    expect(draws(graph)).toBe(refuses(graph));
  });

  it.each(["30m", "12h", "7d", "0d", "1w", "1.5h", "12", 12])("reads maxAge like msh plan: %j", (maxAge) => {
    for (const node of [{ agent: "do" }, { run: "true" }, { approve: "ok?" }]) {
      const graph = withNode({ ...node, maxAge });
      expect([node, draws(graph)]).toEqual([node, refuses(graph)]);
    }
  });

  it("knows the same keywords in a result schema as msh plan", () => {
    const known = Object.keys((graphSchema.definitions as { resultSchema: { properties: object } }).resultSchema.properties);
    // ajv가 표준에 더하거나 옛 판에서 받는 이름. 권하지 않는다.
    const old = ["$async", "$recursiveAnchor", "$recursiveRef", "id", "nullable", "dependencies"];
    const ajv = Object.keys(new Ajv2020().RULES.keywords);
    expect(ajv.filter((name) => !known.includes(name) && !old.includes(name))).toEqual([]);
    for (const name of known) expect(ajv.includes(name) || name === "$anchor" ? name : `${name} is unknown to ajv`).toBe(name);
  });

  it.each([
    { type: "object", required: ["tools"], properties: { tools: { type: "array", items: { type: "object", required: ["name"], properties: { name: { type: "string", description: "npm package name" } } } } } },
    { type: ["string", "null"] }, { enum: ["a", 1] }, { type: "object", additionalProperties: false }, { $defs: { a: { type: "string" } }, $ref: "#/$defs/a" },
    { type: "strin" }, { typ: "string" }, { type: "object", required: "a" }, { type: "object", properties: { a: { typ: "string" } } }, { items: [{ type: "string" }] }, { enum: [] }, { minLength: -1 },
  ])("reads a result schema like msh plan: %j", (result) => {
    const graph = withNode({ run: "true", result });
    expect(draws(graph)).toBe(refuses(graph));
  });

  it("takes values msh runs with although it does not check them", () => {
    const graph = { $schema: "./graph.schema.json", "x-sources": ["src/**"], ...withNode({ run: "true", env: { PORT: 3000, DEBUG: true, NAME: "a" } }) };
    expect([draws(graph), refuses(graph)]).toEqual([false, false]);
  });

  it.each(globSync(["mshr.yaml", "graphs/*.yaml", "docs/runs/*/mshr.yaml", "examples/**/*.yaml"], { cwd: root }))("finds nothing wrong in %s", (path) => {
    editor(parseYaml(read(path)));
    expect(editor.errors).toBeNull();
  });

  // 문서의 표와 스키마가 같은 필드를 말한다.
  it("has the fields the reference lists", () => {
    const doc = read("docs/graph-file.md");
    const rows = (from: string, to: string) => new Set([...doc.slice(doc.indexOf(from), doc.indexOf(to)).matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]!));
    const { properties, definitions } = graphSchema as { properties: object; definitions: { node: { properties: object } } };
    expect([...rows("## Node fields", "## Graph fields")].sort()).toEqual(Object.keys(definitions.node.properties).sort());
    expect(["$schema", ...rows("## Graph fields", "## Strict checking")].sort()).toEqual(Object.keys(properties).sort());
  });
});
