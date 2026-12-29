import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // msh와 git을 여러 번 띄우는 테스트는 혼자 돌려도 2~3초 걸린다. 전체를 함께 돌릴 때 기본값 5초를 넘지 않게 한다.
    testTimeout: 20_000,
    setupFiles: [fileURLToPath(new URL("./vitest.setup.ts", import.meta.url))],
    // plugin/tests는 Claude Code 플러그인 패널 테스트다: claude plugin test plugin 으로 돌린다.
    // examples의 테스트는 따라 해 보는 사람이 node --test로 돌리는 것이다: docs.test.ts가 대신 돌려 본다.
    exclude: [...configDefaults.exclude, "plugin/**", "examples/**"],
    // 테스트가 부르는 msh가 사용자의 최근 프로젝트 목록(~/.local/state/mshr)을 건드리지 않게 한다.
    env: { MSHR_STATE_DIR: mkdtempSync(join(tmpdir(), "mshr-state-")) },
  },
});
