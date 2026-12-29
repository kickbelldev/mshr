import { expect, test } from "vitest";
import { bundledInApp } from "./notices.mjs";

test("앱에 묶이는 npm 패키지와 로고마다 라이선스 글이 있다", async () => {
  const notices = await bundledInApp();
  // 하나는 지도 화면에서, 하나는 앱에서만, 하나는 msh에서만 온다.
  expect(notices.map(({ name }) => name)).toEqual(expect.arrayContaining(["preact", "highlight.js", "yaml", "LobeHub Icons"]));
  for (const { name, license, text } of notices) {
    expect(license, name).toBeTruthy();
    expect(text, name).toMatch(/copyright/i);
  }
});
