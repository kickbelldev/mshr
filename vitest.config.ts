import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // plugin/tests는 Claude Code 플러그인 패널 테스트다: claude plugin test plugin 으로 돌린다.
    exclude: [...configDefaults.exclude, "plugin/**"],
    // 테스트가 부르는 msh가 사용자의 최근 프로젝트 목록(~/.local/state/mshr)을 건드리지 않게 한다.
    env: { MSHR_STATE_DIR: mkdtempSync(join(tmpdir(), "mshr-state-")) },
  },
});
