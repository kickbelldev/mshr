import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter, { addedProjects, bootMessage, parseAgentCommand, parseThreadId, threadStatus } from "./index.js";

// 가짜 t3: 인자를 한 줄씩 기록하고, 마지막 인자가 `-`면 stdin을 "stdin<<...>>"로 기록한다.
// th_gone은 없는 스레드(실패), th_arch는 archived, th_err는 마지막 run이 failed (그래도 메시지를 받으니 살아 있다).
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
for last; do :; done
if [ "$last" = "-" ]; then printf 'stdin<<%s>>\\n' "$(cat)" >> '${log}'; fi
case "$1 $2" in
  "project add") case "$3" in /dup*) echo "already a project" >&2; exit 1 ;; esac; echo "Added project p1." ;;
  "thread start") echo '{"threadId":"th_1","projectId":"p1","runId":"r1"}' ;;
  "thread send") echo '{"threadId":"th_1","runId":"r2"}' ;;
  "thread show")
    case "$*" in
      *th_gone*) echo "Thread th_gone not found." >&2; exit 1 ;;
      *th_arch*) echo '{"thread":{"threadId":"th_arch","status":"completed","archived":true},"messages":[]}' ;;
      *th_err*) echo '{"thread":{"threadId":"th_err","status":"failed","archived":false},"messages":[]}' ;;
      *--json*) echo '{"thread":{"threadId":"th_1","status":"idle"},"messages":[]}' ;;
      *) printf 'th_1  idle  claude/sonnet\\n\\n[user]\\nDo the work.\\n\\n[assistant]\\nhello-mshr\\n' ;;
    esac ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_T3_BIN = fake;
  addedProjects.clear();
});
afterEach(() => {
  for (const k of ["MSHR_T3_BIN", "MSHR_T3_PROVIDER", "MSHR_T3_MODEL", "MSHR_T3_BASE_DIR"]) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("t3code adapter", () => {
  it("derives provider and model from the agent command line", () => {
    expect(parseAgentCommand('claude --model opus "$(cat "$MSHR_BOOT_FILE")"')).toEqual({ provider: "claudeAgent", model: "opus" });
    expect(parseAgentCommand("codex -m=gpt-5")).toEqual({ provider: "codex", model: "gpt-5" });
    expect(parseAgentCommand("bash")).toEqual({});
  });

  it("parses thread ids defensively", () => {
    expect(parseThreadId('{"threadId":"a1"}')).toBe("a1");
    expect(parseThreadId('{"thread":{"id":"b2"}}')).toBe("b2");
    expect(parseThreadId("c3\n")).toBe("c3");
    expect(parseThreadId("")).toBeUndefined();
  });

  it("spawns: adds the project, sends the boot file content via stdin, parses the id", () => {
    const id = adapter.spawn({
      group: "g",
      name: "m1",
      cwd: "/tmp/a b",
      env: { MSHR_BOOT_FILE: boot },
      command: 'claude "$(cat "$MSHR_BOOT_FILE")"',
    });
    expect(id).toBe("th_1");
    expect(addedProjects.has("/tmp/a b")).toBe(true);
    // 새 프로젝트는 기본 모델이 없으므로 provider/model을 항상 넘긴다.
    expect(calls()).toEqual([
      "project add /tmp/a b --title m1",
      "thread start --title m1 --provider claudeAgent --model claude-opus-5-5 --json /tmp/a b -",
      "stdin<<Do the work.",
      "Second line.>>",
    ]);
  });

  it("ignores an already-a-project error but does not record it as added", () => {
    adapter.spawn({ group: "g", name: "m1", cwd: "/dup/x", env: { MSHR_BOOT_FILE: boot }, command: "claude" });
    expect(addedProjects.has("/dup/x")).toBe(false);
    expect(calls()[1]).toMatch(/^thread start /);
  });

  it("always passes provider and model: defaults, command --model, env overrides", () => {
    writeFileSync(boot, "Do the work.");
    const base = { group: "g", name: "m1", cwd: "/w", env: { MSHR_BOOT_FILE: boot } };
    adapter.spawn({ ...base, command: "claude" });
    adapter.spawn({ ...base, command: "claude --model claude-sonnet-5-5 hi" });
    adapter.spawn({ ...base, command: "codex" });
    process.env.MSHR_T3_MODEL = "claude-haiku-5-5";
    adapter.spawn({ ...base, command: "claude --model claude-sonnet-5-5" });
    process.env.MSHR_T3_PROVIDER = "claudeAgent";
    adapter.spawn({ ...base, command: "bash" });
    const starts = calls().filter((l) => l.startsWith("thread start"));
    expect(starts[0]).toBe("thread start --title m1 --provider claudeAgent --model claude-opus-5-5 --json /w -");
    expect(starts[1]).toBe("thread start --title m1 --provider claudeAgent --model claude-sonnet-5-5 --json /w -");
    expect(starts[2]).toBe("thread start --title m1 --provider codex --model gpt-6-astra --json /w -");
    expect(starts[3]).toBe("thread start --title m1 --provider claudeAgent --model claude-haiku-5-5 --json /w -");
    expect(starts[4]).toBe(starts[3]);
  });

  it.each(["fast", "default", "deep"])("passes the terminal model alias %s verbatim", (alias) => {
    process.env.MSHR_T3_PROVIDER = "my-provider";
    adapter.spawn({ group: "g", name: "m1", cwd: "/w", env: { MSHR_BOOT_FILE: boot }, command: `claude --model ${alias}` });
    expect(calls()[1]).toContain(`--provider my-provider --model ${alias} `);
  });

  it("fails when the provider cannot be derived", () => {
    const args = { group: "g", name: "m1", cwd: "/w", env: { MSHR_BOOT_FILE: boot }, command: "bash" };
    expect(() => adapter.spawn(args)).toThrow(/MSHR_T3_PROVIDER/);
    process.env.MSHR_T3_PROVIDER = "custom";
    expect(() => adapter.spawn(args)).toThrow(/MSHR_T3_MODEL/);
  });

  it("fails without a boot file", () => {
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/w", env: {}, command: "claude" })).toThrow(/MSHR_BOOT_FILE/);
  });

  it("sends via stdin without --wait, reads the last lines, checks alive and closes as a no-op", () => {
    adapter.send("th_1", "hello there");
    const text = adapter.read("th_1", 3);
    expect(text).toContain("hello-mshr");
    expect(text.split("\n").length).toBeLessThanOrEqual(3);
    expect(adapter.alive("th_1")).toBe(true);
    expect(adapter.alive("th_gone")).toBe(false);
    expect(adapter.alive("th_arch")).toBe(false);
    expect(adapter.alive("th_err")).toBe(true);
    adapter.close("th_1");
    expect(calls()).toEqual([
      "thread send --json th_1 -",
      "stdin<<hello there>>",
      "thread show --messages 10 th_1",
      "thread show --messages 0 --json th_1",
      "thread show --messages 0 --json th_gone",
      "thread show --messages 0 --json th_arch",
      "thread show --messages 0 --json th_err",
    ]);
  });

  it.each([".mshr/bin", ".mshr/graphs/api/bin"])("tells the thread how to call msh through %s", (shim) => {
    const msg = bootMessage({ MSHR_BOOT_FILE: boot, MSHR_ROOT: "/p/my proj", MSHR_MEMBER: "m1", MSHR_SESSION: "s-1", PATH: `/p/my proj/${shim}:/usr/bin` });
    expect(msg).toContain(`env MSHR_ROOT='/p/my proj' MSHR_MEMBER=m1 MSHR_SESSION=s-1 '/p/my proj/${shim}/msh'`);
    expect(msg.endsWith("Do the work.\nSecond line.\n") || msg.includes("Do the work.")).toBe(true);
  });

  it("maps thread status words to session states", () => {
    // 실측 단어 (docs/t3code-probe/status-words.txt)와 t3 contracts의 나머지 단어
    expect(threadStatus("running")).toEqual({ state: "working" });
    expect(threadStatus("completed")).toEqual({ state: "idle" });
    for (const w of ["preparing", "queued", "starting"]) expect(threadStatus(w)).toEqual({ state: "working" });
    expect(threadStatus("idle")).toEqual({ state: "idle" });
    expect(threadStatus("failed")).toEqual({ state: "idle", detail: "last run failed" });
    expect(threadStatus("rolled_back")?.state).toBe("idle");
    expect(threadStatus("waiting")?.state).toBe("waiting");
    expect(threadStatus({ status: "running", pendingRequestCount: 1 })?.state).toBe("waiting");
    expect(threadStatus("idle", "Waiting for 1 answer.")?.state).toBe("waiting");
    expect(threadStatus({ status: "completed", archived: true })).toEqual({ state: "exited" });
    expect(threadStatus("error")).toBeUndefined();
    expect(threadStatus("something-new")).toBeUndefined();
  });
});
