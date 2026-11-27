import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import adapter, { hcName, herdrStatus } from "./index.js";

// 가짜 hc: 받은 인자를 한 줄씩 기록하고, probe에서 본 모양의 JSON을 출력한다.
// t404는 없는 터미널, t9는 kill된(finished) 터미널이다.
let dir: string;
let log: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-herdr-"));
  log = join(dir, "calls.log");
  const fake = join(dir, "hc");
  // docs/herdr-probe/read.json과 같은 모양. 셸 이스케이프를 피하려고 파일로 둔다.
  const readJson = join(dir, "read.json");
  writeFileSync(readJson, JSON.stringify({ complete: true, how: "history", text: "bash-3.2$ echo hello-mshr\nhello-mshr" }));
  writeFileSync(
    fake,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  run) echo '{"address":"t3b","agent":"sh","cwd":"/tmp","name":"x","state":"live","turn":0}' ;;
  send) echo '{"started":null,"status":null,"turn":0}' ;;
  read) cat '${readJson}' ;;
  get)
    case "$3" in
      t404) echo '{"error":{"kind":"not_found","message":"no terminal"}}'; exit 3 ;;
      t9) echo '{"address":"t9","state":"finished","reason":"killed"}' ;;
      *) echo '{"address":"t3b","state":"live","exit_code":null}' ;;
    esac ;;
  kill) echo '{"address":"t3b","state":"finished","reason":"killed"}' ;;
  rm) echo '{"removed":"t3b"}' ;;
esac
`,
  );
  chmodSync(fake, 0o755);
  process.env.MSHR_HERDR_BIN = fake;
});
afterEach(() => {
  delete process.env.MSHR_HERDR_BIN;
  rmSync(dir, { recursive: true, force: true });
});
const calls = () => readFileSync(log, "utf8").trim().split("\n");

describe("herdr adapter", () => {
  it("makes valid unique hc names", () => {
    const n = hcName("My Member/1");
    expect(n).toMatch(/^[a-z0-9_-]{1,32}$/);
    expect(n.startsWith("my-member-1-")).toBe(true);
    expect(hcName("x".repeat(80)).length).toBeLessThanOrEqual(32);
    expect(hcName("한글")).toMatch(/^mshr-[0-9a-f]{6}$/);
    expect(hcName("a")).not.toBe(hcName("a"));
  });

  it("spawns a background terminal through sh -c with cwd and env, returning the address", () => {
    const id = adapter.spawn({ group: "g", name: "m1", cwd: "/tmp/a b", env: { MSHR_MEMBER: "m1" }, command: "bash" });
    expect(id).toBe("t3b");
    expect(calls()[0]).toMatch(
      /^run --bg --json --name m1-[0-9a-f]{6} --cwd \/tmp\/a b --no-parent -- sh -c cd '\/tmp\/a b' && env MSHR_MEMBER=m1 sh -c bash$/,
    );
  });

  it("sends, reads, checks alive and closes with the target always explicit", () => {
    adapter.send("t3b", "echo hello-mshr");
    expect(adapter.read("t3b", 50)).toBe("bash-3.2$ echo hello-mshr\nhello-mshr");
    expect(adapter.alive("t3b")).toBe(true);
    expect(adapter.alive("t9")).toBe(false);
    expect(adapter.alive("t404")).toBe(false);
    adapter.close("t3b");
    expect(calls()).toEqual([
      "send --json -- t3b echo hello-mshr",
      "read --json --lines 50 t3b",
      "get --json t3b",
      "get --json t9",
      "get --json t404",
      "kill --json t3b",
      "rm --json t3b",
    ]);
  });

  it("close ignores errors from a terminal that is already gone", () => {
    writeFileSync(join(dir, "hc"), "#!/bin/sh\nexit 3\n");
    expect(() => adapter.close("t404")).not.toThrow();
  });

  it("maps the program's reported status, and leaves it to msh when there is none", () => {
    // 실측 (hc 0.1.22 + claude, docs/herdr-probe/status-live.txt): null -> working(+msg) -> done, 폴더 신뢰 질문은 blocked
    expect(herdrStatus({ app: "claude-code", msg: "Listing files in the project directory", state: "working" })).toEqual({ state: "working" });
    expect(herdrStatus({ app: "claude-code", kind: "permission", msg: "trust this folder", state: "blocked" })).toEqual({ state: "waiting", detail: "permission: trust this folder" });
    expect(herdrStatus(null)).toBeUndefined();
    expect(herdrStatus({ state: "working", progress: 40 })).toEqual({ state: "working" });
    expect(herdrStatus({ state: "done" })).toEqual({ state: "idle" });
    expect(herdrStatus({ state: "blocked", kind: "permission", msg: "Allow Bash(rm)?" })).toEqual({ state: "waiting", detail: "permission: Allow Bash(rm)?" });
  });
});
