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

it("says why a command failed rather than where its output ended", () => {
  const stack = "exit 1\nnot ok 2 - stops after three\nAssertionError [ERR_ASSERTION]: expected 3 calls, got 4\n...\nat test/pay.test.js:18:10";
  expect(headlineOf("run", stack)).toBe("AssertionError [ERR_ASSERTION]: expected 3 calls, got 4");
  expect(headlineOf("run", "exit 1\n✖ stops after three\nℹ fail 1")).toBe("✖ stops after three");
  expect(headlineOf("run", "exit 1\nbuilding\nstopped")).toBe("stopped");
  // 성공한 명령이 찍은 오류 같은 줄은 까닭이 아니다.
  expect(headlineOf("run", "exit 0\nwarning: error: ignored\n3 passed")).toBe("3 passed");
  expect(headlineOf("run", "exit 0\nℹ pass 3\nℹ fail 0")).toBe("ℹ pass 3");
});

it("skips lines that only format the report", () => {
  for (const line of ["## Summary", "**Summary:**", "**Summary**:", "---", "```text"]) expect(headlineOf("agent", `${line}\nFixed it.`)).toBe("Fixed it.");
  expect(headlineOf("agent", "**All tests pass**\nmore")).toBe("**All tests pass**");
  expect(headlineOf("agent", "## Done")).toBe("## Done");
});
