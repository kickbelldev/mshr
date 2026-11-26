import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter from "./index.js";

// 가짜 orca: 받은 인자를 한 줄씩 기록하고, 레퍼런스가 설명하는 모양의 JSON을 출력한다.
// (응답 필드 이름은 레퍼런스에 없어 어댑터의 추측과 같은 이름을 쓴다.)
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
  create) echo '{"ok":true,"result":{"terminal":{"handle":"term_42","title":"m1"}}}' ;;
  read) printf '%s\\n' '{"ok":true,"result":{"source":"screen","text":"l1\\nl2\\nhello-mshr\\nl4"}}' ;;
  show) case "$4" in
          term_404) echo "terminal not found" >&2; exit 1 ;;
          term_exit) echo '{"ok":true,"result":{"terminal":{"handle":"term_exit","status":"exited"}}}' ;;
          *) echo '{"ok":true,"result":{"terminal":{"handle":"term_42","status":"running"}}}' ;;
        esac ;;
  send|close) echo '{"ok":true,"result":{}}' ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_ORCA_BIN = fake;
});
afterEach(() => {
  delete process.env.MSHR_ORCA_BIN;
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("orca adapter", () => {
  it("spawns a terminal with path selector, title and cwd/env in the command, and parses the handle", () => {
    const id = adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/a b", env: { MSHR_MEMBER: "m1" }, command: "bash" });
    expect(id).toBe("term_42");
    expect(calls()).toEqual(["terminal create --worktree path:/tmp/a b --title m1 --command cd '/tmp/a b' && env MSHR_MEMBER=m1 bash --json"]);
  });

  it("throws when create returns no handle", () => {
    writeFileSync(fake, "#!/bin/sh\necho '{}'\n");
    expect(() => adapter.spawn({ group: "g", name: "m1", cwd: "/tmp", env: {}, command: "bash" })).toThrow(/handle/);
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

  it("reports alive from show: running true, exited or missing false", () => {
    expect(adapter.alive("term_42")).toBe(true);
    expect(adapter.alive("term_exit")).toBe(false);
    expect(adapter.alive("term_404")).toBe(false);
    expect(calls()).toEqual([
      "terminal show --terminal term_42 --json",
      "terminal show --terminal term_exit --json",
      "terminal show --terminal term_404 --json",
    ]);
  });

  it("closes by handle and ignores a missing terminal", () => {
    adapter.close("term_42");
    writeFileSync(fake, "#!/bin/sh\nexit 1\n");
    expect(() => adapter.close("term_404")).not.toThrow();
    expect(calls()).toEqual(["terminal close --terminal term_42 --json"]);
  });
});
