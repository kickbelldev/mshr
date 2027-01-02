import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // 데스크톱 앱의 번들처럼(packages/desktop/build-bridge.mjs) 마크다운을 글자 그대로 가져온다.
  plugins: [{ name: "markdown-as-text", transform: (text, id) => (id.endsWith(".md") ? `export default ${JSON.stringify(text)}` : undefined) }],
  test: {
    // msh와 git을 여러 번 띄우는 테스트는 혼자 돌려도 2~3초 걸린다. 전체를 함께 돌릴 때 기본값 5초를 넘지 않게 한다.
    testTimeout: 20_000,
    setupFiles: [fileURLToPath(new URL("./vitest.setup.ts", import.meta.url))],
    // examples의 테스트는 따라 해 보는 사람이 node --test로 돌리는 것이다: docs.test.ts가 대신 돌려 본다.
    // bench의 과제에 든 테스트는 에이전트에게 주는 폴더의 것이다.
    exclude: [...configDefaults.exclude, "examples/**", "bench/tasks/**"],
    // 테스트가 부르는 msh가 사용자의 최근 프로젝트 목록(~/.local/state/mshr)을 건드리지 않게 한다.
    env: { MSHR_STATE_DIR: mkdtempSync(join(tmpdir(), "mshr-state-")) },
  },
});
