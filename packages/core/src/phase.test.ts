import { describe, expect, it } from "vitest";
import { blockingPaths } from "./phase.js";

describe("blockingPaths", () => {
  it("collects all required failures through shared dependencies, including optional blocked nodes", () => {
    const causes = blockingPaths([
      { id: "report", needs: ["tests", "compile", "optional-failure", "removed"], phase: "blocked" },
      { id: "tests", needs: ["compile", "lint"], phase: "blocked", optional: true },
      { id: "compile", needs: [], phase: "failed" },
      { id: "lint", needs: [], phase: "failed" },
      { id: "optional-failure", needs: ["other"], phase: "failed", optional: true },
      { id: "removed", needs: ["other"], phase: "removed" },
      { id: "other", needs: [], phase: "failed" },
    ]);
    expect(causes).toEqual(new Map([
      ["tests", new Set(["compile", "lint"])],
      ["report", new Set(["compile", "lint"])],
    ]));
  });

  it("terminates on repeated and cyclic edges and ignores missing prerequisites", () => {
    expect(blockingPaths([
      { id: "a", needs: ["b", "missing"], phase: "blocked" },
      { id: "b", needs: ["a", "f", "f"], phase: "blocked" },
      { id: "f", needs: [], phase: "failed" },
    ])).toEqual(new Map([["a", new Set(["f"])], ["b", new Set(["f"])]]));
  });
});
