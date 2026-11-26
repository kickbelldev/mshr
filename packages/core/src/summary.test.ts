import { describe, expect, it } from "vitest";
import { summarize } from "./engine.js";

describe("summarize", () => {
  it("keeps the tail on success", () => {
    expect(summarize(0, "a\nb\nc\n")).toBe("exit 0\na\nb\nc");
  });

  it("surfaces error lines on failure instead of trailing timings", () => {
    const log = [
      "TAP version 13",
      "ok 1 - sum",
      "not ok 3 - slug",
      "  error: |-",
      "    Expected values to be strictly equal:",
      "    'hello-world!' !== 'hello-world'",
      "# tests 3",
      "# fail 1",
      "# duration_ms 50.9",
    ].join("\n");
    const s = summarize(1, log);
    expect(s).toContain("not ok 3 - slug");
    expect(s).toContain("Expected values to be strictly equal:");
    expect(s).not.toContain("duration_ms");
  });
  it("skips node --test timing lines with the info prefix", () => {
    const s = summarize(0, "ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ duration_ms 50.54\n");
    expect(s).not.toContain("duration_ms");
    expect(s).toContain("ℹ fail 0");
  });
});
