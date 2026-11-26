// 실제 Orca에 대한 어댑터 스모크 테스트: spawn bash -> send -> read -> alive -> close -> not alive.
// Orca 앱이 실행 중이고 CLI가 등록돼 있어야 한다 (orca status --json이 통해야 함). 바이너리 경로는 MSHR_ORCA_BIN.
// 사용: node scripts/orca-smoke.mjs   (아직 Orca가 설치되지 않아 한 번도 돌려 보지 못했다)
import { tmpdir } from "node:os";
import adapter from "../packages/term-orca/dist/index.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (msg) => console.log(`- ${msg}`);
async function until(what, fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(300);
  }
}

let target;
try {
  // cwd는 Orca가 아는 워크트리여야 한다 (--worktree path:<cwd>). 필요하면 MSHR_SMOKE_CWD로 지정한다.
  target = adapter.spawn({ group: "mshr-smoke", name: "smoke", cwd: process.env.MSHR_SMOKE_CWD ?? tmpdir(), env: { MSHR_SMOKE: "1" }, command: "bash" });
  step(`spawn -> ${target}`);
  await until("the terminal to be readable", () => adapter.alive(target));
  step("alive after spawn: true");

  adapter.send(target, "echo hello-$MSHR_SMOKE-mshr");
  step("send: echo hello-$MSHR_SMOKE-mshr");
  await until("hello-1-mshr on screen", () => adapter.read(target, 50).includes("hello-1-mshr"));
  step("read: hello-1-mshr found (env reached the terminal)");

  adapter.close(target);
  step("close");
  await until("the terminal to be gone", () => !adapter.alive(target));
  step("alive after close: false");
  console.log("SMOKE OK");
} catch (err) {
  console.error(`SMOKE FAILED: ${err instanceof Error ? err.message : String(err)}`);
  if (target) {
    try {
      console.error("--- screen:\n" + adapter.read(target, 30));
    } catch {}
    adapter.close(target);
  }
  process.exit(1);
}
