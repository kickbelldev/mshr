import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter, { parseSurface } from "./index.js";

// 가짜 cmux: 받은 인자를 한 줄씩 기록하고, new-split에는 실제 CLI처럼 ref를 출력한다.
let dir: string;
let log: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-cmux-"));
  log = join(dir, "calls.log");
  const fake = join(dir, "cmux");
  writeFileSync(
    fake,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  new-split) echo "OK surface:7 workspace:1" ;;
  read-screen) [ "$3" = "surface:404" ] && { echo "Error: not_found" >&2; exit 1; }; echo "hello-mshr" ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_CMUX_BIN = fake;
});
afterEach(() => {
  delete process.env.MSHR_CMUX_BIN;
  delete process.env.MSHR_CMUX_WORKSPACE;
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("cmux adapter", () => {
  it("parses the surface from new-split output", () => {
    expect(parseSurface("OK surface:12 pane:4 workspace:2")).toBe("surface:12");
    expect(parseSurface("OK surface:1000000002 (461AAD51-184F-4481-B1ED-C77E1169D5E9) workspace:1000000000 (96079B3A-4BC5-4318-B9C4-BCFF9639BBBB)")).toBe("surface:1000000002");
    expect(parseSurface("OK 3F2504E0-4F89-11D3-9A0C-0305E82C3301")).toBe("3F2504E0-4F89-11D3-9A0C-0305E82C3301");
    expect(parseSurface("OK")).toBeUndefined();
  });

  it("spawns a split with cwd and env in the command line", () => {
    process.env.MSHR_CMUX_WORKSPACE = "workspace:2";
    const id = adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/a b", env: { MSHR_MEMBER: "m1" }, command: "bash" });
    expect(id).toBe("surface:7");
    expect(calls()[0]).toBe("new-split right --workspace workspace:2 --focus false --command cd '/tmp/a b' && env MSHR_MEMBER=m1 sh -c bash");
  });

  it("sends pasted text then Enter, reads, checks alive and closes by surface", () => {
    adapter.send("surface:7", "echo hello-mshr");
    expect(adapter.read("surface:7", 50)).toContain("hello-mshr");
    expect(adapter.alive("surface:7")).toBe(true);
    expect(adapter.alive("surface:404")).toBe(false);
    adapter.close("surface:7");
    expect(calls()).toEqual([
      "send --surface surface:7 --paste echo hello-mshr",
      "send-key --surface surface:7 enter",
      "read-screen --surface surface:7 --lines 50",
      "read-screen --surface surface:7 --lines 1",
      "read-screen --surface surface:404 --lines 1",
      "close-surface --surface surface:7 --force",
    ]);
  });
});
