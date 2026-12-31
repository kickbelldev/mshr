import { afterEach, expect, it, vi } from "vitest";
import { Login } from "./env.js";

afterEach(() => vi.unstubAllEnvs());

it("leaves out what the app was opened from, before and after the login shell answers", async () => {
  vi.stubEnv("T3CODE_THREAD_ID", "outer");
  vi.stubEnv("MSHR_MEMBER", "dev-1");
  // 셸 설정이 다시 정한 것도 뺀다.
  const login = new Login(() => Promise.resolve({ PATH: process.env.PATH, EDITOR: "vi", MSHR_CLIENT: "codex", CODEX_THREAD_ID: "outer" }));
  expect(login.now).not.toHaveProperty("T3CODE_THREAD_ID");
  expect(login.now).not.toHaveProperty("MSHR_MEMBER");
  expect(await login.ready).toEqual({ PATH: process.env.PATH, EDITOR: "vi" });
});
