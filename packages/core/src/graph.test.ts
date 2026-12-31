import { describe, expect, it } from "vitest";
import { findCycle, validateGraph, expandTemplates, planWarnings } from "./graph.js";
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


describe("planWarnings", () => {
  const warn = (nodes: GraphSpec["nodes"]) => planWarnings({ version: 1, nodes }).map((w) => `${w.node ?? "-"}: ${w.message}`);

  it("flags an agent node with no check after it, and one asked to change many files", () => {
    const w = warn({ big: { agent: "Fix src/a.ts, src/b.ts and src/c.ts." } });
    expect(w).toEqual([expect.stringMatching(/^big: no check/), expect.stringMatching(/^big: .*3 files/)]);
  });

  it("does not ask for a check after an agent node that only reads and reports", () => {
    const w = warn({ test: { run: "npm test", optional: true }, review: { agent: "테스트 결과를 보고 실패 원인을 정리해라. 코드는 고치지 마라.", needs: ["test"] }, explain: { agent: "Summarize the failures for the team", needs: ["test"] } });
    expect(w).toEqual([]);
    expect(warn({ impl: { agent: "로그인 화면을 구현해라" } })).toEqual([expect.stringMatching(/^impl: no check/)]);
  });

  it("does not count test files or files it is told only to read", () => {
    const w = warn({
      fix: { agent: "Make test/ledger.test.js pass by editing ONLY src/ledger.js (src/money.js is already fixed; do not edit it). Do not touch src/report.js." },
      check: { run: "npm test", needs: ["fix"] },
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
  });

  it("does not say so when a list found at run time, or another branch, lets agent nodes run side by side", () => {
    const list = warn({ find: { agent: "list", result: "list" }, "look-{item}": { agent: "look at {item}", each: { from: "find" } }, sum: { agent: "sum up", needs: ["look-{item}"] } });
    expect(list.join()).not.toMatch(/one at a time/);
    // 깊이는 서로 다르지만 기다리는 사이가 아니다
    const branch = warn({ a: { agent: "a" }, r: { run: "true" }, b: { agent: "b", needs: ["r"] }, r2: { run: "true", needs: ["r"] }, c: { agent: "c", needs: ["r2"] } });
    expect(branch.join()).not.toMatch(/one at a time/);
  });
});

it("validates runner commands and concurrency before scheduling", () => {
  for (const max of [0, -1, 1.5]) {
    expect(validateGraph({ version: 1, nodes: {}, runners: { fake: { command: "echo ok", max } } })[0]?.message).toMatch(/fake.*max/);
  }
  expect(validateGraph({ version: 1, nodes: {}, runners: { bad: " " } })[0]?.message).toMatch(/command/);
});
