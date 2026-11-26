import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter from "./index.js";

// 가짜 orca: 받은 인자를 한 줄씩 기록하고, 실제 CLI 봉투 {"id","ok","result"|"error"} 모양의 JSON을 출력한다.
// read/show는 result.terminal.{handle,status,tail} (help 기준), create 응답의 핸들 위치는 추측이다.
// selector가 path:/tmp/nope 로 시작하면 실제 Orca처럼 selector_not_found (종료 코드 1, stdout JSON)로 거절한다.
let dir: string;
let log: string;
let fake: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-orca-"));
  log = join(dir, "calls.log");
  fake = join(dir, "orca");
  writeFileSync(
    fake,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
[ "$1" = terminal ] || exit 2
case "$2" in
  create)
    case "$4" in
      path:/tmp/nope*)
        printf '%s\\n' "{\\"id\\":\\"r1\\",\\"ok\\":false,\\"error\\":{\\"code\\":\\"selector_not_found\\",\\"data\\":{\\"selector\\":\\"$4\\"}}}"
        exit 1 ;;
    esac
    echo '{"id":"req_1","ok":true,"result":{"terminal":{"handle":"term_42","title":"m1"}}}' ;;
  read) echo '{"id":"req_2","ok":true,"result":{"terminal":{"handle":"term_42","status":"running","source":"screen","tail":["l1","l2","hello-mshr","l4"]}}}' ;;
  show) case "$4" in
          term_404) echo "terminal not found" >&2; exit 1 ;;
          term_err) echo '{"id":"r","ok":false,"error":{"code":"terminal_not_found"}}'; exit 1 ;;
          term_exit) echo '{"id":"r","ok":true,"result":{"terminal":{"handle":"term_exit","status":"exited"}}}' ;;
          term_closed) echo '{"id":"r","ok":true,"result":{"terminal":{"handle":"term_closed","orphaned":true,"connected":false,"writable":false,"exitCause":{"kind":"operator_close"},"preview":"bye","title":"cd"}}}' ;;
          *) echo '{"id":"r","ok":true,"result":{"terminal":{"handle":"term_42","connected":true,"orphaned":false,"writable":true,"title":"cd"}}}' ;;
        esac ;;
  send|close) echo '{"id":"r","ok":true,"result":{}}' ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_ORCA_BIN = fake;
});
afterEach(() => {
  delete process.env.MSHR_ORCA_BIN;
  delete process.env.MSHR_ORCA_WORKTREE;
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("orca adapter", () => {
  it("spawns a terminal with path selector, title and cwd/env in the command, and parses the handle from result", () => {
    const id = adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/a b", env: { MSHR_MEMBER: "m1" }, command: "bash" });
    expect(id).toBe("term_42");
    expect(calls()).toEqual(["terminal create --worktree path:/tmp/a b --title m1 --command cd '/tmp/a b' && env MSHR_MEMBER=m1 sh -c bash --keep-open --json"]);
  });

  it("falls back to --worktree active when the path selector is not registered in Orca", () => {
    const id = adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/nope", env: {}, command: "bash" });
    expect(id).toBe("term_42");
    const c = calls();
    expect(c).toHaveLength(2);
    expect(c[0]).toContain("terminal create --worktree path:/tmp/nope --title m1");
    expect(c[1]).toContain("terminal create --worktree active --title m1");
  });

  it("uses only MSHR_ORCA_WORKTREE when set, without fallback", () => {
    process.env.MSHR_ORCA_WORKTREE = "name:mine";
    adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/nope", env: {}, command: "bash" });
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain("terminal create --worktree name:mine --title m1");
    process.env.MSHR_ORCA_WORKTREE = "path:/tmp/nope";
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/nope", env: {}, command: "bash" })).toThrow(/selector_not_found/);
    expect(calls()).toHaveLength(2);
  });

  it("does not take the envelope request id as the handle, and throws when create returns none", () => {
    writeFileSync(fake, `#!/bin/sh\necho '{"id":"req_9","ok":true,"result":{}}'\n`);
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/tmp", env: {}, command: "bash" })).toThrow(/handle/);
  });

  it("throws on ok:false even with exit 0", () => {
    writeFileSync(fake, `#!/bin/sh\necho '{"id":"r","ok":false,"error":{"code":"runtime_unavailable"}}'\n`);
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/tmp", env: {}, command: "bash" })).toThrow(/runtime_unavailable/);
  });

  it("sends text with --enter", () => {
    adapter.send("term_42", "echo hi");
    expect(calls()).toEqual(["terminal send --terminal term_42 --text echo hi --enter --json"]);
  });

  it("reads the rendered screen and keeps the last lines", () => {
    expect(adapter.read("term_42", 50)).toBe("l1\nl2\nhello-mshr\nl4");
    expect(adapter.read("term_42", 2)).toBe("hello-mshr\nl4");
    expect(calls()[0]).toBe("terminal read --terminal term_42 --screen --json");
  });

  it("reports alive from show: running true, exited or missing or ok:false false", () => {
    expect(adapter.alive("term_42")).toBe(true);
    expect(adapter.alive("term_exit")).toBe(false);
    expect(adapter.alive("term_closed")).toBe(false);
    expect(adapter.alive("term_404")).toBe(false);
    expect(adapter.alive("term_err")).toBe(false);
    expect(calls()).toEqual([
      "terminal show --terminal term_42 --json",
      "terminal show --terminal term_exit --json",
      "terminal show --terminal term_closed --json",
      "terminal show --terminal term_404 --json",
      "terminal show --terminal term_err --json",
    ]);
  });

  it("closes by handle and ignores a missing terminal", () => {
    adapter.close("term_42");
    writeFileSync(fake, "#!/bin/sh\nexit 1\n");
    expect(() => adapter.close("term_404")).not.toThrow();
    expect(calls()).toEqual(["terminal close --terminal term_42 --json"]);
  });
});
