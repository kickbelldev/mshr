// 실제 T3 Code에 대한 어댑터 스모크 테스트 (에이전트가 실제로 두 턴을 돈다).
// 앱 또는 `t3 serve`가 떠 있고 claude provider가 로그인돼 있어야 한다. 사용: node scripts/t3code-smoke.mjs
// 흐름: 임시 폴더 -> spawn(claude, 부트 파일) -> hello-mshr 대기 -> send -> second-mshr 대기 -> alive -> close(no-op)
//       -> 이 스모크가 추가한 임시 프로젝트만 `t3 project remove --force`로 정리한다 (실패해도 정리).
// 선택: MSHR_T3_BIN, MSHR_T3_PROVIDER, MSHR_T3_MODEL, MSHR_T3_BASE_DIR
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import adapter, { lastStartOutput } from "../packages/term-t3code/dist/index.js";

// 스모크는 싼 모델로 돌린다 (명시한 환경 변수가 우선).
process.env.MSHR_T3_PROVIDER ??= "claudeAgent";
process.env.MSHR_T3_MODEL ??= "claude-haiku-5-5";
const bin = process.env.MSHR_T3_BIN ?? "t3";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (msg) => console.log(`- ${msg}`);
async function until(what, fn, ms = 120000) {
  const end = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(3000);
  }
}
const t3 = (args) =>
  execFileSync(bin, [...args, ...(process.env.MSHR_T3_BASE_DIR ? ["--base-dir", process.env.MSHR_T3_BASE_DIR] : [])], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "mshr-t3-smoke-")));
const bootFile = join(cwd, "boot.md");
writeFileSync(bootFile, "Reply with exactly: hello-mshr\n");
let target;
let failed = false;
try {
  target = adapter.spawn({ group: "mshr-smoke", name: "mshr-smoke", cwd, env: { MSHR_BOOT_FILE: bootFile }, command: "claude" });
  step(`spawn -> thread ${target}`);
  // JSON 모양을 한 번 보기 위해 start와 show의 원본을 출력한다.
  console.log("--- raw `thread start --json`:\n" + lastStartOutput);
  console.log("--- raw `thread show --json`:\n" + t3(["thread", "show", "--messages", "5", "--json", target]));
  step(`alive after spawn: ${adapter.alive(target)}`);

  await until("hello-mshr in the thread", () => /hello-mshr/.test(adapter.read(target, 100).replace(/Reply with exactly: hello-mshr/, "")));
  step("read: hello-mshr found");

  adapter.send(target, "Reply with exactly: second-mshr");
  step("send: second-mshr request");
  await until("second-mshr in the thread", () => /second-mshr/.test(adapter.read(target, 100).replace(/Reply with exactly: second-mshr/, "")));
  step("read: second-mshr found");

  if (!adapter.alive(target)) throw new Error("alive returned false for a live thread");
  step("alive: true");
  adapter.close(target);
  step("close (no-op: t3 has no thread stop/archive)");
  console.log("SMOKE OK");
} catch (err) {
  failed = true;
  console.error(`SMOKE FAILED: ${err instanceof Error ? err.message : String(err)}`);
  if (target) {
    try {
      console.error("--- read:\n" + adapter.read(target, 60));
    } catch {}
  }
} finally {
  try {
    t3(["project", "remove", "--force", cwd]);
    step(`removed scratch project ${cwd}`);
  } catch (e) {
    console.error(`could not remove scratch project ${cwd}: ${e instanceof Error ? e.message : e}`);
  }
  rmSync(cwd, { recursive: true, force: true });
}
if (failed) process.exit(1);
