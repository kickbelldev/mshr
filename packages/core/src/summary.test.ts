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
  it("picks lines matching the node's report pattern", () => {
    const log = "building\nSMOKE OK spawn\nnoise\nSMOKE OK read\nduration_ms 12";
    expect(summarize(0, log, "SMOKE")).toBe("exit 0\nSMOKE OK spawn\nSMOKE OK read");
  });
  it("falls back to the default summary when report matches nothing or is invalid", () => {
    expect(summarize(0, "a\nb", "ZZZ")).toBe(summarize(0, "a\nb"));
    expect(summarize(0, "a\nb", "(")).toBe(summarize(0, "a\nb"));
  });
});
