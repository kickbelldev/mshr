import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter, { parseAgentCommand } from "./index.js";

// 가짜 t3: 받은 인자를 한 줄씩 기록하고, 소스(thread.ts)가 말하는 모양으로 출력한다.
// 이름이 th_gone인 스레드는 없는 것처럼 실패하고, th_arch는 archived 상태를 돌려준다.
let dir: string;
let log: string;
let boot: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-t3-"));
  log = join(dir, "calls.log");
  boot = join(dir, "boot.md");
  writeFileSync(boot, "Do the work.\nSecond line.\n");
  const fake = join(dir, "t3");
  writeFileSync(
    fake,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1 $2" in
  "project add") echo "Added project p1 (x) at $3." ;;
  "thread start") echo '{"threadId":"th_1","projectId":"p1","runId":"r1"}' ;;
  "thread send") echo '{"threadId":"th_1","runId":"r2","delivery":"queued"}' ;;
  "thread show")
    case "$3" in
      th_gone) echo "Thread th_gone is not a thread." >&2; exit 1 ;;
      th_arch) echo '{"thread":{"threadId":"th_arch","status":"archived"},"messages":[],"error":null}' ;;
      *)
        case "$*" in
          *--json*) echo '{"thread":{"threadId":"th_1","status":"idle","pendingRequestCount":0},"messages":[],"error":null}' ;;
          *) printf 'title\\nth_1  idle  claude/sonnet\\n\\n[user]\\nDo the work.\\n\\n[assistant]\\nhello-mshr\\n' ;;
        esac ;;
    esac ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_T3_BIN = fake;
});
afterEach(() => {
  for (const k of ["MSHR_T3_BIN", "MSHR_T3_PROVIDER", "MSHR_T3_MODEL", "MSHR_T3_PROJECT", "MSHR_T3_BASE_DIR"]) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("t3code adapter", () => {
  it("derives provider and model from the agent command line", () => {
    expect(parseAgentCommand('claude --model opus "$(cat "$MSHR_BOOT_FILE")"')).toEqual({ provider: "claude", model: "opus" });
    expect(parseAgentCommand("codex -m=gpt-5")).toEqual({ provider: "codex", model: "gpt-5" });
    expect(parseAgentCommand("bash")).toEqual({});
  });

  it("spawns a thread: adds the project, reads the boot file as first message, parses the id", () => {
    const id = adapter.spawn({
      group: "g",
      name: "m1",
      cwd: "/tmp/a b",
      env: { MSHR_BOOT_FILE: boot, MSHR_MEMBER: "m1" },
      command: 'claude "$(cat "$MSHR_BOOT_FILE")"',
    });
    expect(id).toBe("th_1");
    // 모델을 모르면 provider도 생략한다 (--provider는 --model과 함께만 허용).
    // 로그는 인자를 공백으로 이어 쓰므로 메시지의 줄바꿈이 로그 줄을 나눈다.
    expect(readFileSync(log, "utf8")).toBe("project add /tmp/a b\nthread start /tmp/a b Do the work.\nSecond line.\n --title m1 --json\n");
  });

  it("passes provider and model together when known, with env overrides", () => {
    // 로그 줄이 메시지의 줄바꿈에서 나뉘지 않도록 한 줄짜리 부트 파일을 쓴다.
    writeFileSync(boot, "Do the work.");
    const base = { group: "g", name: "m1", cwd: "/w", env: { MSHR_BOOT_FILE: boot } };
    adapter.spawn({ ...base, command: "claude --model opus" });
    process.env.MSHR_T3_PROVIDER = "codexAlt";
    adapter.spawn({ ...base, command: "claude --model opus" });
    process.env.MSHR_T3_MODEL = "gpt-5";
    adapter.spawn({ ...base, command: "codex" });
    const starts = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("thread start"));
    expect(starts[0]).toContain("--title m1 --provider claude --model opus --json");
    expect(starts[1]).toContain("--provider codexAlt --model opus");
    expect(starts[2]).toContain("--provider codexAlt --model gpt-5");
  });

  it("uses MSHR_T3_PROJECT without adding a project, and fails without a boot file", () => {
    process.env.MSHR_T3_PROJECT = "proj-9";
    adapter.spawn({ group: "g", name: "m1", cwd: "/w", env: { MSHR_BOOT_FILE: boot }, command: "claude" });
    expect(calls()[0]).toMatch(/^thread start proj-9 /);
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/w", env: {}, command: "claude" })).toThrow(/MSHR_BOOT_FILE/);
  });

  it("sends without waiting, reads the last lines, checks alive and closes as a no-op", () => {
    adapter.send("th_1", "hello there");
    const text = adapter.read("th_1", 3);
    expect(text).toContain("hello-mshr");
    expect(text.split("\n").length).toBeLessThanOrEqual(3);
    expect(adapter.alive("th_1")).toBe(true);
    expect(adapter.alive("th_gone")).toBe(false);
    expect(adapter.alive("th_arch")).toBe(false);
    adapter.close("th_1");
    expect(calls()).toEqual([
      "thread send th_1 hello there --json",
      "thread show th_1 --messages 10",
      "thread show th_1 --messages 0 --json",
      "thread show th_gone --messages 0 --json",
      "thread show th_arch --messages 0 --json",
    ]);
  });
});
