// 실제 T3 Code에 대한 어댑터 스모크 테스트: spawn(첫 메시지) -> read -> alive -> send -> read -> close(no-op).
// 먼저 `t3 serve`로 서버를 띄우고, 사용할 provider가 로그인돼 있어야 한다. 에이전트가 실제로 한 턴씩 돈다.
// 사용: node scripts/t3code-smoke.mjs   (선택: MSHR_T3_BIN, MSHR_T3_PROVIDER, MSHR_T3_MODEL, MSHR_T3_PROJECT)
// 주의: 임시 폴더를 T3 Code 프로젝트로 등록하고 스레드를 만든다. close는 no-op이라 정리는 T3 Code에서 직접 한다.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import adapter from "../packages/term-t3code/dist/index.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (msg) => console.log(`- ${msg}`);
async function until(what, fn, ms = 120000) {
  const end = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(2000);
  }
}

let target;
try {
  const cwd = mkdtempSync(join(tmpdir(), "mshr-t3-smoke-"));
  const bootFile = join(cwd, "boot.md");
  writeFileSync(bootFile, "Reply with exactly the single word: pong-mshr-1\n");
  target = adapter.spawn({
    group: "mshr-smoke",
    name: "smoke",
    cwd,
    env: { MSHR_BOOT_FILE: bootFile, MSHR_SMOKE: "1" },
    command: process.env.MSHR_T3_SMOKE_COMMAND ?? 'claude "$(cat "$MSHR_BOOT_FILE")"',
  });
  step(`spawn -> thread ${target}`);
  if (!adapter.alive(target)) throw new Error("thread not alive after spawn");
  step("alive after spawn: true");

  await until("pong-mshr-1 in the thread", () => adapter.read(target, 50).includes("pong-mshr-1"));
  step("read: first message answered (boot file reached the agent)");

  adapter.send(target, "Reply with exactly the single word: pong-mshr-2");
  step("send: second message");
  await until("pong-mshr-2 in the thread", () => adapter.read(target, 50).includes("pong-mshr-2"));
  step("read: second message answered");

  adapter.close(target);
  step("close (no-op: t3 thread has no stop/archive)");
  console.log(`SMOKE OK (thread ${target}; hint: ${adapter.attachHint("mshr-smoke")})`);
} catch (err) {
  console.error(`SMOKE FAILED: ${err instanceof Error ? err.message : String(err)}`);
  if (target) {
    try {
      console.error("--- thread:\n" + adapter.read(target, 30));
    } catch {}
  }
  process.exit(1);
}
