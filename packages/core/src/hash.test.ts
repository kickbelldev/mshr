import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readTailForAgent, summarize, summarizeFile } from "./engine.js";
import { hashInputs, sha256, sha256File } from "./hash.js";
import { agentSummary } from "./runners.js";

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-file-"));
  path = join(dir, "log");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("hashes empty, multi-chunk and UTF-8 files with the same prefix as the log fingerprint", () => {
  for (const text of ["", "x".repeat(300_000), "한글🙂".repeat(50_000)]) {
    writeFileSync(path, text);
    expect(sha256File(path, "2\n")).toBe(sha256(`2\n${text}`));
    expect(sha256File(path, Buffer.from("0\n"))).toBe(sha256(`0\n${text}`));
    expect(hashInputs(dir, ["log"])).toEqual([["log", sha256(text)]]);
  }
});

it("preserves report priority, useful tails, and the first eight unique errors across chunks", () => {
  const log = [
    ...Array.from({ length: 10 }, (_, i) => `  ERROR ${i}\nERROR ${i}`),
    "pass\n".repeat(300_000), "tick\rold\r\x1b[32mREPORT 1\x1b[0m\r",
    ...Array.from({ length: 7 }, (_, i) => `  REPORT ${i + 2}`),
    "time 99s", "", "end",
  ].join("\n");
  writeFileSync(path, log);
  for (const code of [0, 2]) {
    for (const report of [undefined, "report", "not present", "["]) {
      expect(summarizeFile(path, code, report)).toBe(summarize(code, log, report));
    }
  }
  expect(summarizeFile(path, 2)).toBe(["exit 2", ...Array.from({ length: 8 }, (_, i) => `ERROR ${i}`), "...", "  REPORT 7", "  REPORT 8", "end"].join("\n"));
  expect(summarizeFile(path, 0, "report")).toBe("exit 0\n  REPORT 4\n  REPORT 5\n  REPORT 6\n  REPORT 7\n  REPORT 8");
});

it("decodes across a chunk boundary and keeps bounded tails for oversized lines", () => {
  const split = " ".repeat(65534) + "\r한🙂";
  const long = "x".repeat(2 ** 21);
  writeFileSync(path, long);
  expect(summarizeFile(path, 0)).toBe(summarize(0, long));
  expect(summarizeFile(path, 0).length).toBeLessThanOrEqual(4096);
  expect(summarizeFile(path, 0)).toContain("chars omitted");
  for (const [log, expected] of [
    [split, "한🙂"],

    [long + "\r\x1b[32mcomplete\x1b[0m\r\n", "complete"],
    ["", ""],
  ] as const) {
    writeFileSync(path, log);
    expect(summarizeFile(path, 0)).toBe(summarize(0, log));
    expect(summarizeFile(path, 0)).toBe(expected ? `exit 0\n${expected}` : "exit 0");
  }
});

it("reads the full agent output up to the byte limit and drops only an incomplete leading character", () => {
  writeFileSync(path, "한🙂\n");
  expect(readTailForAgent(path)).toBe("한🙂\n");
  const end = "z".repeat(4 * 1024 * 1024 - 2);
  writeFileSync(path, "before🙂" + end);
  expect(readTailForAgent(path)).toBe(end);
  expect(readTailForAgent(path, end.length + 4)).toBe("🙂" + end);
});

it("drops a truncated leading line so a cut on '{' does not break trailing agent JSON parsing", () => {
  const resultJson = JSON.stringify({ result: "done ok", total_cost_usd: 1.5, is_error: true });
  const target = '{"k":' + "z".repeat(4 * 1024 * 1024 - resultJson.length - 7) + "\n" + resultJson + "\n";
  writeFileSync(path, "earlier line\n" + target);
  const tail = readTailForAgent(path);
  expect(tail).toBe(resultJson + "\n");
  expect(agentSummary(tail)).toEqual({
    summary: "the agent reported an error\ndone ok",
    failed: true,
    reason: "the agent reported an error",
    costUsd: 1.5,
  });
});
