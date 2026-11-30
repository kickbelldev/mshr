import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // plugin/tests는 Claude Code 플러그인 패널 테스트다: claude plugin test plugin 으로 돌린다.
    exclude: [...configDefaults.exclude, "plugin/**"],
  },
});
