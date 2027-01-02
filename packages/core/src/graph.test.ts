import { describe, expect, it } from "vitest";
import { findCycle, validateGraph, expandTemplates, planWarnings, preparePlan } from "./graph.js";
import type { GraphSpec, NodeSpec } from "./types.js";

describe("validateGraph", () => {
  it("accepts a valid graph", () => {
    const g: GraphSpec = {
      version: 1,
      nodes: {
        install: { run: "pnpm install" },
        test: { run: "pnpm test", needs: ["install"] },
        review: { agent: "summarize failures", needs: ["test"] },
      },
    };
    expect(validateGraph(g)).toEqual([]);
  });

  it("rejects nodes with both or neither of run/agent", () => {
    const g: GraphSpec = { version: 1, nodes: { a: { run: "x", agent: "y" }, b: {} } };
    expect(validateGraph(g)).toHaveLength(2);
  });

  it("rejects unknown dependencies", () => {
    const g: GraphSpec = { version: 1, nodes: { a: { run: "x", needs: ["nope"] } } };
    expect(validateGraph(g)[0]?.message).toContain("unknown dependency");
  });

  it("detects cycles", () => {
    const g: GraphSpec = {
      version: 1,
      nodes: { a: { run: "x", needs: ["c"] }, b: { run: "x", needs: ["a"] }, c: { run: "x", needs: ["b"] } },
    };
    expect(findCycle(g)).toEqual(["a", "c", "b", "a"]);
  });
});

describe("expandTemplates", () => {
  it("makes one node per each entry and spreads needs on the template id", () => {
    const { graph, errors } = expandTemplates({
      version: 1,
      nodes: {
        brief: { agent: "write brief.md" },
        "research-{tool}": { agent: "research {name} into research/{tool}.md (node {id})", needs: ["brief"], inputs: ["research/{tool}.md"], each: [{ tool: "clova", name: "Clova Note" }, { tool: "otter", name: "Otter.ai" }] },
        "check-{tool}": { run: "node check.mjs {tool} ${HOME}", needs: ["research-{tool}"], fixes: "research-{tool}", each: [{ tool: "clova" }, { tool: "otter" }] },
        compare: { agent: "compare {count} tools", needs: ["research-{tool}", "check-{tool}"], vars: { count: "2" } },
      },
    });
    expect(errors).toEqual([]);
    expect(Object.keys(graph.nodes)).toEqual(["brief", "research-clova", "research-otter", "check-clova", "check-otter", "compare"]);
    expect(graph.nodes["research-otter"]).toEqual({ agent: "research Otter.ai into research/otter.md (node research-otter)", needs: ["brief"], inputs: ["research/otter.md"] });
    // 같은 변수를 쓰는 템플릿끼리는 짝이 맞고, 모르는 {이름}(셸 변수 등)은 그대로 둔다.
    expect(graph.nodes["check-clova"]).toEqual({ run: "node check.mjs clova ${HOME}", needs: ["research-clova"], fixes: ["research-clova"] });
    expect(graph.nodes["compare"]!.needs).toEqual(["research-clova", "research-otter", "check-clova", "check-otter"]);
    expect(graph.nodes["compare"]!.agent).toBe("compare 2 tools");
    expect(validateGraph(graph)).toEqual([]);
  });

  it("rejects each without a placeholder in the id, and bad entries", () => {
    expect(expandTemplates({ version: 1, nodes: { a: { run: "x", each: [{ t: "1" }] } } }).errors[0]!.message).toMatch(/needs a \{name\}/);
    expect(expandTemplates({ version: 1, nodes: { "a-{t}": { run: "x", each: [] } } }).errors[0]!.message).toMatch(/non-empty list/);
  });

  it("hands numbers and booleans in env over as text, also next to vars", () => {
    const written = { run: "serve", env: { PORT: 3000, DEBUG: true, URL: "http://{host}" }, vars: { host: "localhost" } } as unknown as NodeSpec;
    const { graph, errors } = expandTemplates({ version: 1, nodes: { a: written } });
    expect(errors).toEqual([]);
    expect(graph.nodes.a).toEqual({ run: "serve", env: { PORT: "3000", DEBUG: "true", URL: "http://localhost" } });
  });

  it.each([["cwd", 5, /`cwd` must be text/], ["title", 2026, /`title` must be text/], ["env", 5, /`env` must be a map/], ["env", { A: null }, /`env` must be a map/]])("refuses %s: %j when planning, not while it runs", (field, value, message) => {
    const { errors } = expandTemplates({ version: 1, nodes: { a: { run: "true", [field]: value } as NodeSpec } });
    expect(errors).toEqual([{ node: "a", message: expect.stringMatching(message) }]);
  });

  it("only accepts fixes that point upstream", () => {
    const errors = validateGraph({ version: 1, nodes: { a: { agent: "a" }, b: { run: "true", fixes: "a" }, c: { run: "true", needs: ["a"], fixes: "a" } } });
    expect(errors).toEqual([{ node: "b", message: expect.stringMatching(/not upstream/) }]);
  });
});


describe("fields msh does not know", () => {
  const nodes = { a: { run: "true", inputs: [], result: "a list" } };
  it.each<[string, object, string[]]>([
    ["at the top", { vars: { a: "b" }, team: {}, typo: 1 }, ["unknown graph field: vars; it only works inside a node", "unknown graph field: team; did you mean teams?", "unknown graph field: typo"]],
    ["in the maps of the graph", { budget: { usd: 1, agentRun: 3 }, org: { maxMember: 2 }, teams: { web: { own: ["a"] } }, runners: { mine: { command: "x", limit: 3 }, short: "x" } },
      ["unknown budget field: agentRun; did you mean agentRuns?", "unknown org field: maxMember; did you mean maxMembers?", "unknown teams.web field: own; did you mean owns?", "unknown runners.mine field: limit"]],
    ["inside a node", { nodes: { ...nodes, b: { run: "true", inputs: [], need: ["a"] }, c: { run: "true", inputs: [], needs: ["a"], when: { from: "a", equal: "x" } }, "d-{t}": { run: "true", inputs: [], each: { from: "a", paht: "x" } } } },
      ["b: unknown node field: need; did you mean needs?", "c: unknown when field: equal; did you mean equals?", "d-{t}: unknown each field: paht"]],
    ["but not the ones only editors or YAML anchors use", { $schema: "./graph.schema.json", "x-sources": ["src/**"] }, []],
  ])("%s", (_where, fields, expected) => {
    const spec = { version: 1, nodes, ...fields } as GraphSpec;
    const said = (list: { node?: string; message: string }[]) => list.map((w) => (w.node ? `${w.node}: ` : "") + w.message);
    expect(said(preparePlan(spec).errors)).toEqual([]);
    expect(said(preparePlan(spec, true).errors)).toEqual(expected);
    expect(said(planWarnings(preparePlan(spec).graph))).toEqual(expect.arrayContaining(expected));
  });

  // 그대로 받으면 msh run이 죽는다.
  it.each(["templates", "planned"])("refuses what msh keeps for itself even without --strict: %s", (field) => {
    expect(preparePlan({ version: 1, nodes, [field]: { x: { run: "true" } } } as GraphSpec).errors).toEqual([{ message: expect.stringContaining(`\`${field}\``) }]);
  });
});

describe("planWarnings", () => {
  const warn = (nodes: GraphSpec["nodes"]) => planWarnings({ version: 1, nodes }).map((w) => `${w.node ?? "-"}: ${w.message}`);

  it("flags an agent node with no check after it", () => {
    expect(warn({ big: { agent: "Fix src/a.ts, src/b.ts and src/c.ts." } })).toEqual([expect.stringMatching(/^big: no check/)]);
  });

  it("asks to split an agent node only when its parts can be checked separately", () => {
    const check = { run: "npm test", needs: ["a"], fixes: "a" };
    const split = (agent: string, checks: GraphSpec["nodes"] = { check }) => warn({ a: { agent }, ...checks }).filter((w) => /^a: .*checked separately/.test(w));
    // 파일이 여럿이고 길어도 한 결과물이면 나누라고 하지 않는다: 읽을 파일, 코드와 그 테스트, 요구 사항 목록
    expect(split("Write report.md from brief.md, compare.md and research/a.md.")).toEqual([]);
    expect(split(`Rewrite src/term.ts.\n- bin: from the environment\n- send: paste, then Enter\n- close: kill, then remove\nAdd src/term.test.ts and scripts/smoke.mjs. ${"Details. ".repeat(100)}`)).toEqual([]);
    expect(split("Do these:\n1. Fix src/a.ts\n2. Fix src/b.ts\n3. Write docs/c.md")).toEqual([expect.stringMatching(/3 listed items/)]);
    const on = (...inputs: string[]) => ({ ...check, run: `check ${inputs[0]}`, inputs });
    expect(split("Write the post and the slides.", { post: on("out/post.md"), slides: on("out/slides.md") })).toEqual([expect.stringMatching(/post, slides check different files/)]);
    expect(split("Fix the parser.", { unit: on("src/**", "test/unit.js"), cli: on("src/parser.js", "test/cli.js") })).toEqual([]);
  });

  it("says when one check is all that covers several agent nodes", () => {
    const write = (n: string) => ({ agent: `Write out/${n}.md` });
    const all = { run: "check all", needs: ["a", "b"] };
    expect(warn({ a: write("a"), b: write("b"), all })).toEqual([expect.stringMatching(/^all: this is the only check for a, b;/)]);
    const own = (n: string) => ({ run: `check ${n}`, needs: [n], fixes: n });
    expect(warn({ a: write("a"), b: write("b"), "check-a": own("a"), "check-b": own("b"), all: { run: "check all", needs: ["check-a", "check-b"] } })).toEqual([]);
    const item = { find: { agent: "list", result: "list" }, "fix-{f}": { agent: "fix {f}", each: { from: "find" } } };
    expect(warn({ ...item, all: { run: "npm test", needs: ["fix-{f}"] } })).toEqual([expect.stringMatching(/^all: this is the only check for fix-\{f\};/)]);
  });

  it("says where a failed check would stop the run", () => {
    const fix = { agent: "fix src/a.js" };
    const graph = { fix, build: { run: "build", needs: ["fix"] }, test: { run: "npm test", needs: ["build"] } };
    expect(warn(graph)).toEqual([expect.stringMatching(/^-: if build, test fail, .*on build, fixes: fix/)]);
    // 되돌리는 검사 뒤의 명령, 승인 뒤의 명령, 실패해도 되는 명령, 보고만 하는 노드 뒤의 명령은 묻지 않는다
    expect(warn({ fix, test: { run: "npm test", needs: ["fix"], fixes: "fix" }, merge: { run: "merge", needs: ["test"] } })).toEqual([]);
    expect(warn({ fix, test: { run: "npm test", needs: ["fix"], fixes: ["fix"], inputs: ["src/**"] }, ok: { approve: "ok?", needs: ["test"] }, ship: { run: "ship", needs: ["ok"] } })).toEqual([]);
    expect(warn({ fix, test: { run: "npm test", needs: ["fix"], fixes: "fix" }, bench: { run: "bench", needs: ["fix"], optional: true } })).toEqual([]);
    expect(warn({ look: { agent: "Summarize the failures" }, post: { run: "post", needs: ["look"] } })).toEqual([]);
  });

  it("warns when checks of different items run the same command", () => {
    const item = (n: string) => ({ [n]: { agent: `fix src/${n}.js` }, [`check-${n}`]: { run: "npm test", needs: [n], fixes: n } });
    expect(warn({ ...item("a"), ...item("b") })).toEqual([expect.stringMatching(/^check-a: check-a, check-b run the same command/)]);
    // 차례로 하는 일이면 앞의 일이 끝난 뒤라 괜찮다
    expect(warn({ ...item("a"), ...item("b"), b: { agent: "fix src/b.js", needs: ["check-a"] } }).join()).not.toMatch(/same command/);
    const other = { ...item("a"), ...item("b") };
    other["check-b"] = { ...other["check-b"]!, cwd: "packages/b" };
    expect(warn(other)).toEqual([]);
    const each = (run: string) => warn({ find: { agent: "list", result: "list" }, "fix-{f}": { agent: "fix {f}", each: { from: "find" } }, "check-{f}": { run, needs: ["fix-{f}"], fixes: "fix-{f}", each: { from: "find" } } });
    expect(each("npm test")).toEqual([expect.stringMatching(/^check-\{f\}: every item runs the same command/)]);
    expect(each("npm test {f}")).toEqual([]);
  });

  it("does not ask for a check after an agent node that only reads and reports", () => {
    const w = warn({ test: { run: "npm test", optional: true }, review: { agent: "테스트 결과를 보고 실패 원인을 정리해라. 코드는 고치지 마라.", needs: ["test"] }, explain: { agent: "Summarize the failures for the team", needs: ["test"] } });
    expect(w).toEqual([]);
    expect(warn({ impl: { agent: "로그인 화면을 구현해라" } })).toEqual([expect.stringMatching(/^impl: no check/)]);
  });

  it("does not count test files or files it is told only to read", () => {
    const w = warn({
      fix: { agent: "Make test/ledger.test.js pass by editing ONLY src/ledger.js (src/money.js is already fixed; do not edit it). Do not touch src/report.js." },
      check: { run: "npm test", needs: ["fix"], fixes: "fix" },
    });
    expect(w).toEqual([]);
  });

  it("warns when fingerprint: exit hides a run node's output from an agent node that reads it", () => {
    const w = warn({ tests: { run: "npm test", fingerprint: "exit", optional: true }, triage: { agent: "list failures", needs: ["tests"], result: "list" }, t: { run: "true", needs: ["triage"] } });
    expect(w).toEqual([expect.stringMatching(/^tests: fingerprint: exit hides this node's output from triage/)]);
  });

  it("says when agent nodes can only run one at a time", () => {
    const w = warn({ a: { agent: "a" }, b: { agent: "b", needs: ["a"] }, c: { agent: "c", needs: ["b"] }, t: { run: "true", needs: ["a", "b", "c"] } });
    expect(w.at(-1)).toMatch(/only run one at a time/);
    expect(warn({ fix: { agent: "fix it" }, t: { run: "true", needs: ["fix"], fixes: "fix" }, review: { agent: "review", needs: ["t"] } }).join()).toMatch(/2 agent nodes can only run one at a time/);
  });

  it("does not say so when the steps are apart for another reason: an approval, or another model", () => {
    expect(warn({ plan: { agent: "draft" }, ok: { approve: "Go?", needs: ["plan"] }, b: { agent: "b", needs: ["ok"] } }).join()).not.toMatch(/one at a time/);
    expect(warn({ a: { agent: "a", model: "fast" }, b: { agent: "b", needs: ["a"], model: "deep" } }).join()).not.toMatch(/one at a time/);
  });

  it("does not say so when a list found at run time, or another branch, lets agent nodes run side by side", () => {
    const list = warn({ find: { agent: "list", result: "list" }, "look-{item}": { agent: "look at {item}", each: { from: "find" } }, sum: { agent: "sum up", needs: ["look-{item}"] } });
    expect(list.join()).not.toMatch(/one at a time/);
    // 깊이는 서로 다르지만 기다리는 사이가 아니다
    const branch = warn({ a: { agent: "a" }, r: { run: "true" }, b: { agent: "b", needs: ["r"] }, r2: { run: "true", needs: ["r"] }, c: { agent: "c", needs: ["r2"] } });
    expect(branch.join()).not.toMatch(/one at a time/);
  });
});

it("says at once that files in msh's own folder are not seen, instead of failing when the node ends", () => {
  expect(validateGraph({ version: 1, nodes: { a: { agent: "x", outputs: ["out.md", ".mshr/work/a.json"] } } })).toEqual([{ node: "a", message: expect.stringMatching(/has \.mshr\/work\/a\.json, but msh does not look/) }]);
  expect(planWarnings({ version: 1, nodes: { a: { run: "true", inputs: ["./.mshr/work/a.json"] } } })).toEqual([{ node: "a", message: expect.stringMatching(/does not look at files under \.mshr/) }]);
});

it("validates runner commands and concurrency before scheduling", () => {
  for (const max of [0, -1, 1.5]) {
    expect(validateGraph({ version: 1, nodes: {}, runners: { fake: { command: "echo ok", max } } })[0]?.message).toMatch(/fake.*max/);
  }
  expect(validateGraph({ version: 1, nodes: {}, runners: { bad: " " } })[0]?.message).toMatch(/command/);
});
