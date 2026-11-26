// 실제 herdr(hc)에 대한 어댑터 스모크 테스트: spawn bash -> send -> read -> alive -> close -> not alive.
// herdr-core 서버가 떠 있어야 한다. 사용: node scripts/herdr-smoke.mjs
import { tmpdir } from "node:os";
import adapter from "../packages/term-herdr/dist/index.js";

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
  target = adapter.spawn({
    group: "mshr-smoke",
    name: "smoke",
    cwd: tmpdir(),
    env: { MSHR_SMOKE: "1" },
    command: 'echo "boot-$MSHR_SMOKE-mshr"; exec bash',
  });
  step(`spawn -> ${target}`);
  await until("boot-1-mshr on screen", () => adapter.read(target, 50).includes("boot-1-mshr"));
  step("read: boot-1-mshr found (env reached the terminal)");

  adapter.send(target, "echo hello-$MSHR_SMOKE-mshr");
  step("send: echo hello-$MSHR_SMOKE-mshr");
  await until("hello-1-mshr on screen", () => adapter.read(target, 50).includes("hello-1-mshr"));
  step("read: hello-1-mshr found");

  if (!adapter.alive(target)) throw new Error("terminal should be alive");
  step("alive: true");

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
