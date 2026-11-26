// 실제 cmux에 대한 어댑터 스모크 테스트: spawn bash -> send -> read -> alive -> close -> not alive.
// cmux 안의 터미널에서 실행한다 (소켓 접근 모드 cmuxOnly). 사용: node scripts/cmux-smoke.mjs
import { tmpdir } from "node:os";
import adapter from "../packages/term-cmux/dist/index.js";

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
  target = adapter.spawn({ group: "mshr-smoke", name: "smoke", cwd: tmpdir(), env: { MSHR_SMOKE: "1" }, command: 'echo "boot-$MSHR_SMOKE-mshr"; exec bash' });
  step(`spawn -> ${target}`);
  await until("the split to be readable", () => adapter.alive(target));
  step("alive after spawn: true");
  // 명령 안의 $VAR가 env 적용 뒤에 풀리는지 (멤버의 "$(cat "$MSHR_BOOT_FILE")"와 같은 경우)
  await until("boot-1-mshr on screen", () => adapter.read(target, 50).includes("boot-1-mshr"));
  step("read: boot-1-mshr found ($VAR in the command expanded after env)");

  adapter.send(target, "echo hello-$MSHR_SMOKE-mshr");
  step("send: echo hello-$MSHR_SMOKE-mshr");
  await until("hello-1-mshr on screen", () => adapter.read(target, 50).includes("hello-1-mshr"));
  step("read: hello-1-mshr found (env reached the split)");

  adapter.close(target);
  step("close");
  await until("the split to be gone", () => !adapter.alive(target));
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
