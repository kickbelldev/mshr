// 실제 Orca에 대한 어댑터 스모크 테스트: spawn bash -> send -> read -> alive -> close -> not alive.
// Orca 앱이 실행 중이고 CLI가 등록돼 있어야 한다 (orca status --json이 통해야 함). 바이너리 경로는 MSHR_ORCA_BIN.
// 사용: node scripts/orca-smoke.mjs   (MSHR_ORCA_WORKTREE로 worktree selector를 강제할 수 있다)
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
  // cwd가 Orca에 등록돼 있지 않으면 어댑터가 path: selector 실패 뒤 --worktree active로 다시 시도한다. MSHR_SMOKE_CWD로 cwd를 지정할 수 있다.
  target = adapter.spawn({ group: "mshr-smoke", name: "smoke", cwd: process.env.MSHR_SMOKE_CWD ?? tmpdir(), env: { MSHR_SMOKE: "1" }, command: 'echo "boot-$MSHR_SMOKE-mshr"; exec bash' });
  step(`spawn -> ${target}`);
  await until("the terminal to be readable", () => adapter.alive(target));
  step("alive after spawn: true");
  // 시작 명령이 로그인 셸에 타이핑되는 동안 send하면 echo가 bash 전에 zsh로 들어간다. boot 마커로 bash 진입을 기다린다.
  // (명령 안의 $VAR가 env 적용 뒤에 풀리는지도 함께 확인한다.)
  await until("boot-1-mshr on screen", () => adapter.read(target, 50).includes("boot-1-mshr"));
  step("read: boot-1-mshr found ($VAR in the command expanded after env)");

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
