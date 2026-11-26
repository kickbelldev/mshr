import { describe, expect, it } from "vitest";
import { findCycle, validateGraph } from "./graph.js";
import type { GraphSpec } from "./types.js";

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
