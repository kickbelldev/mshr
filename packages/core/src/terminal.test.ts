import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandLine, tmuxAdapter } from "./terminal.js";

describe("commandLine", () => {
  it("expands $VAR and $(..) in the command after env is applied", () => {
    const dir = mkdtempSync(join(tmpdir(), "mshr-cl-"));
    try {
      writeFileSync(join(dir, "boot.md"), "hello boot");
      const line = commandLine({
        cwd: dir,
        env: { BOOT: join(dir, "boot.md"), WHO: "it's me" },
        command: `printf '%s|%s|%s' "$(cat "$BOOT")" "$WHO" "$(basename "$PWD")"`,
      });
      // 대화형 셸에 입력되는 것과 같게, 바깥 셸이 이 줄 전체를 해석한다
      const out = execFileSync("sh", ["-c", line], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
      expect(out).toBe(`hello boot|it's me|${dir.split("/").pop()}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs the command directly when there is no env", () => {
    expect(commandLine({ cwd: "/tmp", env: {}, command: "bash" })).toBe("cd /tmp && bash");
  });
});

it.each([{}, { CLIENT: "explicit", MEMBER: "new" }])("clears client markers inside the shell after applying %j", env => {
  const line = commandLine({ cwd: "/tmp", command: 'printf "%s/%s" "${CLIENT-unset}" "$MEMBER"', env, unsetEnv: ["CLIENT"] });
  expect(execFileSync("sh", ["-c", line], { encoding: "utf8", env: { ...process.env, CLIENT: "outer", MEMBER: "old" } }))
    .toBe(`unset/${env.MEMBER ?? "old"}`);
});

it("clears the tmux server's markers in the launched command and restores the member PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "mshr-tmux-"));
  const path = process.env.PATH;
  try {
    writeFileSync(join(dir, "tmux"), '#!/bin/sh\nfor last do :; done\nprintf "%s" "$last" > "$0.args"\n', { mode: 0o755 });
    process.env.PATH = `${dir}:${path}`;
    tmuxAdapter.spawn({ group: "group", name: "member", cwd: dir, command: 'printf "%s/%s" "${CLIENT-unset}" "$PATH"',
      env: { PATH: "/member path" }, unsetEnv: ["CLIENT"] });
    const line = readFileSync(join(dir, "tmux.args"), "utf8");
    expect(execFileSync("/bin/sh", ["-c", line], { encoding: "utf8", env: { CLIENT: "tmux" } })).toBe("unset//member path");
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});
