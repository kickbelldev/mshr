import { expect, it } from "vitest";
import { headlineOf } from "./headline.js";

it("takes the last line of a command's output and the first line of what an agent or the user wrote", () => {
  const text = "exit 0\nbuilding\n3 passed\n";
  expect(headlineOf("run", text)).toBe("3 passed");
  expect(headlineOf("run", "exit 0")).toBeUndefined();
  expect(headlineOf("agent", "\nFixed it.\n\n- detail")).toBe("Fixed it.");
  expect(headlineOf("approval", "yes\nbut squash it")).toBe("yes");
  expect(headlineOf("agent", undefined)).toBeUndefined();
});

it("skips lines that only format the report", () => {
  for (const line of ["## Summary", "**Summary:**", "**Summary**:", "---", "```text"]) expect(headlineOf("agent", `${line}\nFixed it.`)).toBe("Fixed it.");
  expect(headlineOf("agent", "**All tests pass**\nmore")).toBe("**All tests pass**");
  expect(headlineOf("agent", "## Done")).toBe("## Done");
});
