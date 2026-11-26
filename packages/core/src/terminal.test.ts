import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandLine } from "./terminal.js";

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
