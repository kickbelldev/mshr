import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { claimNext, completeAgent, describeTask, UnfitResult } from "./agent.js";
import { runWorker } from "./engine.js";
import { expandTemplates, planWarnings, validateGraph } from "./graph.js";
import { describeSchema, pathProblem, schemaError, schemaProblems, type ResultSchema } from "./result-schema.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

const yaml = (text: string) => parse(text) as ResultSchema;
const SCHEMA = yaml(`
type: object
required: [tools, verdict]
properties:
  tools:
    type: array
    items:
      type: object
      required: [name, stars]
      properties:
        name: { type: string, description: npm package }
        stars: { type: number }
  verdict: { enum: [ok, needs-work] }
  note: { type: [string, "null"] }
  extra: { type: array }
`);

describe("a result schema", () => {
  it("accepts what fits", () => {
    expect(schemaProblems(SCHEMA, { tools: [{ name: "a", stars: 1, url: "x" }], verdict: "ok" })).toEqual([]);
    expect(schemaProblems(SCHEMA, { tools: [], verdict: "ok", note: null })).toEqual([]);
  });

  it("names every place that differs", () => {
    expect(schemaProblems(SCHEMA, { tools: [{ name: "a", stars: "many" }, { name: "b", star: 2 }], verdit: "ok", note: 3 }).sort()).toEqual([
      "note: must be string or null, got 3",
      "the result: verdict is missing (it has tools, verdit, note)",
      'tools[0].stars: must be number, got "many"',
      "tools[1]: stars is missing (it has name, star)",
    ]);
    expect(schemaProblems(SCHEMA, { tools: [], verdict: "go" })).toEqual(['verdict: must be one of "ok", "needs-work", got "go"']);
    expect(schemaProblems({ type: "array" }, { items: [] })).toEqual(["the result: must be array, got an object"]);
    expect(schemaProblems({ type: "object", additionalProperties: false, properties: { "a/b": { minLength: 2 } } }, { "a/b": "x", c: 1 })).toEqual([
      "the result: c is not one of its fields",
      "a/b: must NOT have fewer than 2 characters",
    ]);
  });

  it.each([
    ["[string]", /must be a JSON Schema \(a map\)/],
    ["{ tools: [string] }", /unknown keyword: "tools"/],
    ["{ type: object, propertes: {} }", /unknown keyword: "propertes"/],
    ["{ type: strng }", /type must be/],
    ["{ type: object, properties: { a: string } }", /JSON Schema: properties\/a must be object,boolean$/],
    ["{ $ref: 'https://example.com/x' }", /can't resolve reference/],
  ])("explains what is wrong with %s", (schema, message) => {
    expect(schemaError(yaml(schema))).toMatch(message);
  });

  it("takes any standard schema, formats and references inside it included", () => {
    expect(schemaError(yaml("{ properties: { at: { type: string, format: date-time } }, required: [at] }"))).toBeUndefined();
    const tree = yaml("{ $ref: '#/$defs/node', $defs: { node: { type: object, required: [id], properties: { id: { type: string }, in: { type: array, items: { $ref: '#/$defs/node' } } } } } }");
    expect(schemaProblems(tree, { id: "a", in: [{ id: 1 }] })).toEqual(["in[0].id: must be string, got 1"]);
    expect(pathProblem(tree, "in", { list: true })).toBeUndefined();
  });

  it("tells a reader of a path that is not declared, is no list, may be missing, or never has that value", () => {
    expect(pathProblem(SCHEMA, "tools", { list: true })).toBeUndefined();
    expect(pathProblem(SCHEMA, "tools.0.name", { values: ["x"] })).toBeUndefined();
    expect(pathProblem(SCHEMA, "note", {})).toBeUndefined();
    expect(pathProblem({}, undefined, { list: true })).toBeUndefined();
    expect(pathProblem(SCHEMA, "tool", { list: true })).toBe("its result schema does not declare tool (it has tools, verdict, note, extra)");
    expect(pathProblem(SCHEMA, "extra", { list: true })).toBe("its result may lack extra; add extra to `required` in its schema");
    expect(pathProblem(SCHEMA, undefined, { list: true })).toBe("its result is not declared as an array");
    expect(pathProblem(SCHEMA, "verdict", { values: ["needs_work"] })).toMatch(/^verdict can never be "needs_work" \(must be one of/);
  });
});

describe("a node that declares a result schema", () => {
  let root: string;
  let store: Store;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mshr-schema-"));
    store = Store.init(root);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const errorsOf = (nodes: Record<string, NodeSpec>) => validateGraph(expandTemplates({ version: 1, nodes }).graph).map((e) => `${e.node}: ${e.message}`);
  const plan = (nodes: Record<string, NodeSpec>, more: Partial<GraphSpec> = {}) => {
    const { graph } = expandTemplates({ version: 1, nodes, ...more });
    expect(validateGraph(graph)).toEqual([]);
    store.append({ type: "plan", graph });
  };
  const node = (id: string) => deriveState(store.events()).nodes.get(id)!;
  const run = () => runWorker(store, { pollMs: 20 });
  const prompt = (id: string) => readFileSync(join(store.dir, "runs", id, "prompt.md"), "utf8");
  const result = yaml("{ type: object, required: [verdict], properties: { verdict: { enum: [ok, needs-work] } } }");

  it("is checked against the nodes that read it when the graph is planned", () => {
    expect(errorsOf({
      judge: { run: "true", result },
      bad: { run: "true", result: yaml("{ type: str }") },
      typo: { run: "true", needs: ["judge"], when: { from: "judge", path: "verdict", equals: "needs work" } },
      "x-{item}": { run: "true", each: { from: "judge", path: "verdict" } },
      fine: { run: "true", needs: ["judge"], when: { from: "judge", path: "verdict", in: ["ok"] } },
    })).toEqual([
      expect.stringMatching(/^bad: `result` is not a valid JSON Schema: type must be/),
      expect.stringMatching(/^typo: when: judge: verdict can never be "needs work"/),
      expect.stringMatching(/^x-\{item\}: each: judge: verdict is not declared as an array/),
    ]);
  });

  it("is warned about when no field is required", () => {
    const warnings = (result: NodeSpec["result"]) => planWarnings({ version: 1, nodes: { a: { run: "true", result } } }).map((w) => w.message);
    expect(warnings(yaml("{ type: array, items: { type: object, properties: { file: { type: string } } } }"))).toEqual([expect.stringMatching(/no `required` \(file\)/)]);
    expect(warnings(result)).toEqual([]);
    expect(warnings("{ file }")).toEqual([]);
  });

  it("keeps the assignment until the agent hands over a result that fits", async () => {
    plan({ a: { agent: "decide", result } });
    await run();
    expect(describeTask(deriveState(store.events()), "a")!.result).toBe(describeSchema(result));
    const { claim } = claimNext(store)!;
    const events = store.events().length;
    expect(() => completeAgent(store, "a", { claim: claim!, result: { verdict: "go" } })).toThrow(UnfitResult);
    expect(() => completeAgent(store, "a", { claim: claim!, result: { verdict: "go" } })).toThrow(/verdict: must be one of "ok", "needs-work", got "go"[^]*Nothing was recorded/);
    expect(store.events()).toHaveLength(events);
    completeAgent(store, "a", { claim: claim!, result: { verdict: "ok" } });
    expect(node("a")).toMatchObject({ status: "succeeded", result: { verdict: "ok" } });
  });

  it("fails a command whose JSON differs, and does not retry it unless told to", async () => {
    plan({ a: { run: `echo '{"verdict": "go"}' > "$MSHR_RESULT"; echo x >> tries`, result } });
    await run();
    expect(node("a").status).toBe("failed");
    expect(node("a").summary).toMatch(/must be one of "ok", "needs-work", got "go"\nIt must be: .*\nIt wrote: \{"verdict":"go"\}/);
    expect(readFileSync(join(root, "tries"), "utf8")).toBe("x\n");
  });

  // 부를 때마다 answers의 다음 줄을 결과로 쓰는 러너. "-"면 쓰지 않고, "!"면 일을 못 했다고 끝낸다.
  const runner = (...answers: string[]) => {
    writeFileSync(join(root, "answers"), answers.map((a) => `${a}\n`).join(""));
    return {
      runners: {
        fake: 'cat > /dev/null; echo x >> tries-$MSHR_NODE; a=$(sed -n "$(($(wc -l < tries-$MSHR_NODE)))p" answers); case "$a" in -) ;; !) echo "FAILED: the change is wrong"; exit 0;; *) echo "$a" > "$MSHR_RESULT";; esac; echo DONE',
      },
    };
  };
  const tries = (id: string) => readFileSync(join(root, `tries-${id}`), "utf8").length / 2;

  it.each([
    ["does not match", '{"verdict":"go"}', /- verdict: must be one of "ok", "needs-work", got "go"/],
    ["is missing", "-", /must write its result as JSON/],
    ["is not JSON", "ok", /not valid JSON/],
  ])("asks a headless agent once more when its result %s, and says why", async (_why, first, told) => {
    plan({ a: { agent: "decide", runner: "fake", result } }, runner(first, '{"verdict":"ok"}'));
    await run();
    expect(node("a")).toMatchObject({ status: "succeeded", result: { verdict: "ok" } });
    expect(tries("a")).toBe(2);
    expect(prompt("a")).toMatch(told);
    expect(prompt("a")).toContain("Its file changes are still in place");
  });

  it("stops asking after that, or right away with retries: 0", async () => {
    const wrong = '{"verdict":"go"}';
    plan({ a: { agent: "decide", runner: "fake", result }, b: { agent: "decide", runner: "fake", result, retries: 0 } }, runner(wrong, wrong, wrong));
    await run();
    expect([node("a").status, tries("a"), node("b").status, tries("b")]).toEqual(["failed", 2, "failed", 1]);
  });

  it("does not send the work back to the node before it when only the review's result was wrong", async () => {
    plan({
      work: { run: "echo x >> worked", inputs: [] },
      review: { agent: "review", runner: "fake", result, needs: ["work"], fixes: "work", retries: 1 },
    }, runner('{"verdict":"go"}', "!", '{"verdict":"ok"}'));
    await run();
    // 결과가 틀린 첫 번째는 리뷰만 다시, 일을 못 받아들인 두 번째는 앞 노드로 돌려보낸다. 첫 번째는 돌려보낸 횟수로 세지 않는다.
    expect(readFileSync(join(root, "worked"), "utf8")).toBe("x\nx\n");
    expect([node("review").status, tries("review")]).toEqual(["succeeded", 3]);
  });

  it("does not reuse a cached result that was recorded under the same words but never checked", async () => {
    const wrong = { run: `echo '{"verdict": "go"}' > "$MSHR_RESULT"`, inputs: [] };
    plan({ a: { ...wrong, result: describeSchema(result) } });
    await run();
    expect(node("a").status).toBe("succeeded");
    plan({ a: { ...wrong, result } });
    await run();
    expect(node("a").status).toBe("failed");
  });
});
