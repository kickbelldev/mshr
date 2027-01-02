/** 한 번 돌리기: 빈 폴더에 일감을 두고, 에이전트에게 맡기고, 끝난 폴더를 채점하고, 남은 기록을 모은다. */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, journals } from "./analyze.mjs";
import { AGENTS, ARMS, envOf, promptOf, setUp } from "./arms.mjs";
import { put } from "./files.mjs";
import { claudeUsage, codexThreads, codexUsage } from "./usage.mjs";

/** 결과 폴더 안의 이름이자, 이미 돌린 것을 알아보는 열쇠. */
export const nameOf = ({ agent, task, arm, rep }) => `${agent}-${task}-${arm}-${rep}`;

const git = (dir, ...args) => spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "ignore" });

/** 이어지는 일(task.after)이 시작하는 폴더: 같은 에이전트가 같은 방식으로 앞 일을 끝낸 곳. from은 다른 결과 폴더. */
export const startOf = (cell, task, places) => places.map((at) => join(at, nameOf({ ...cell, task: task.after }), "folder")).find((at) => existsSync(at));

/** 에이전트를 한 번 부른다. cut: 이 폴더가 이렇게 되면 갑자기 끊는다. */
export async function session({ agent, arm, model, effort, place, dir, env, prompt, minutes, log, cut }) {
  const started = Date.now();
  const ended = await new Promise((done) => {
    const child = spawn(agent, AGENTS[agent].args({ arm, model, effort, place, dir }), { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    child.stdout.pipe(createWriteStream(`${log}.jsonl`));
    child.stderr.pipe(createWriteStream(`${log}.stderr.log`));
    const stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } };
    let why;
    const timer = setTimeout(() => { why = { late: true }; stop(); }, minutes * 60_000);
    const watch = cut && setInterval(() => { if (!why && cut(dir)) { why = { cut: true }; stop(); } }, 500);
    const quit = () => { stop(); process.exit(130); };
    process.once("SIGINT", quit);
    process.once("SIGTERM", quit);
    child.on("error", (error) => done({ error: error.message }));
    child.on("close", (code) => {
      clearTimeout(timer);
      clearInterval(watch);
      process.off("SIGINT", quit);
      process.off("SIGTERM", quit);
      done({ code, ...why });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
  return { started, finished: Date.now(), ...ended };
}

/** 일할 빈 폴더. 이름이 무엇을 견주는지 에이전트에게 알려 주지 않게 한다. */
export function makeFolder(place) {
  const made = join(place.work, `job-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(made, { recursive: true });
  return realpathSync(made);
}

/** 지금 있는 것을 모두 커밋한다. */
export function commit(dir) {
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "start");
}

export async function runOnce(cell, task, { place, model, effort, from = [] }) {
  const { agent, arm, rep } = cell;
  const name = nameOf(cell);
  const start = task.after && startOf(cell, task, [place.results, ...from]);
  if (task.after && !start) throw new Error(`${name} goes on from ${task.after}, which has no result`);
  const dir = makeFolder(place);
  const out = join(place.results, name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // 이어지는 일은 앞 일이 끝난 폴더를 커밋해 두고, 사용자가 바꾼 파일만 커밋하지 않은 채로 둔다.
  if (start) cpSync(start, dir, { recursive: true });
  else put(dir, task.files(rep));
  setUp(place, dir, arm, agent);
  commit(dir);
  if (start) put(dir, task.files(rep));

  const env = envOf(place, arm);
  const call = { agent, arm, model, effort, place, dir, env, minutes: task.minutes };
  const before = task.cut && await session({ ...call, prompt: promptOf(task, arm, agent), log: join(out, "before"), cut: task.cut });
  const ended = await session({ ...call, prompt: promptOf(before ? { request: task.resume } : task, arm, agent), log: join(out, "steps") });
  const { started, finished } = ended;
  const graphs = ARMS[arm].mshr ? journals(dir) : [];
  // 리드가 먼저 끝나도 msh의 워커가 남아 있을 수 있다. 다음 차례와 섞이지 않게 멈춘다. 기록은 그 전의 것을 본다.
  if (ARMS[arm].mshr) spawnSync("msh", ["stop"], { cwd: dir, env, stdio: "ignore", timeout: 20_000 });

  const text = existsSync(join(out, "steps.jsonl")) ? readFileSync(join(out, "steps.jsonl"), "utf8") : "";
  const usage = agent === "claude" ? claudeUsage(text) : codexUsage(text, codexThreads(dir, started));
  const graph = ARMS[arm].mshr ? analyze(graphs, started, finished) : undefined;
  const checks = await task.grade(dir, rep);
  const passed = checks.filter((c) => c.ok).length;
  const result = {
    ...cell, model, ...(effort ? { effort } : {}), startedAt: new Date(started).toISOString(), seconds: (finished - started) / 1000,
    // 끊긴 첫 번째 대화. 위의 시간과 아래의 사용량은 이어받은 대화의 것만이다.
    ...(before ? { before: { seconds: (before.finished - before.started) / 1000, cut: !!before.cut } } : {}),
    exit: ended.code ?? ended.error, ...(ended.late ? { late: true } : {}),
    score: passed / checks.length, passed, checks: checks.length, perfect: passed === checks.length, missed: checks.filter((c) => !c.ok),
    ...usage,
    ...(usage.usd === undefined ? {} : { usd: usage.usd + (graph?.headlessUsd ?? 0) }),
    ...(ARMS[arm].mshr ? { usedGraph: !!graph?.worked, graph: graph ?? null } : {}),
  };
  writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  // 만든 것과 그래프의 기록을 남긴다. 채점을 고치면 다시 채점하고, 이어지는 일이 여기서 시작한다.
  cpSync(dir, join(out, "folder"), { recursive: true, filter: (path) => !/\/(\.git|node_modules)$/.test(path) });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return result;
}
