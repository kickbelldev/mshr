/** 한 번 돌리기: 빈 폴더에 일감을 두고, 에이전트에게 맡기고, 끝난 폴더를 채점하고, 남은 기록을 모은다. */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, journals } from "./analyze.mjs";
import { AGENTS, envOf, promptOf, setUp } from "./arms.mjs";
import { put } from "./files.mjs";
import { claudeUsage, codexThreads, codexUsage } from "./usage.mjs";

/** 결과 폴더 안의 이름이자, 이미 돌린 것을 알아보는 열쇠. */
export const nameOf = ({ agent, task, arm, rep }) => `${agent}-${task}-${arm}-${rep}`;

const git = (dir, ...args) => spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "ignore" });

export async function runOnce(cell, task, { place, model, effort, log = () => {} }) {
  const { agent, arm, rep } = cell;
  const name = nameOf(cell);
  // 폴더 이름이 무엇을 견주는지 에이전트에게 알려 주지 않게 한다.
  const made = join(place.work, `job-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(made, { recursive: true });
  const dir = realpathSync(made);
  const out = join(place.results, name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  put(dir, task.files(rep));
  setUp(place, dir, arm, agent);
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "start");

  const env = envOf(place, arm);
  const started = Date.now();
  const ended = await new Promise((done) => {
    const child = spawn(agent, AGENTS[agent].args({ arm, model, effort, place, dir }), { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    child.stdout.pipe(createWriteStream(join(out, "steps.jsonl")));
    child.stderr.pipe(createWriteStream(join(out, "stderr.log")));
    const stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } };
    let late = false;
    const timer = setTimeout(() => { late = true; stop(); }, task.minutes * 60_000);
    const quit = () => { stop(); process.exit(130); };
    process.once("SIGINT", quit);
    process.once("SIGTERM", quit);
    child.on("error", (error) => done({ error: error.message }));
    child.on("close", (code) => {
      clearTimeout(timer);
      process.off("SIGINT", quit);
      process.off("SIGTERM", quit);
      done({ code, late });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(promptOf(task, arm, agent));
  });
  const finished = Date.now();
  const graphs = arm === "mshr" ? journals(dir) : [];
  // 리드가 먼저 끝나도 msh의 워커가 남아 있을 수 있다. 다음 차례와 섞이지 않게 멈춘다. 기록은 그 전의 것을 본다.
  if (arm === "mshr") spawnSync("msh", ["stop"], { cwd: dir, env, stdio: "ignore", timeout: 20_000 });

  const text = existsSync(join(out, "steps.jsonl")) ? readFileSync(join(out, "steps.jsonl"), "utf8") : "";
  const usage = agent === "claude" ? claudeUsage(text) : codexUsage(text, codexThreads(dir, started - 1000));
  const graph = arm === "mshr" ? analyze(graphs, started, finished) : undefined;
  const checks = await task.grade(dir, rep);
  const passed = checks.filter((c) => c.ok).length;
  const result = {
    ...cell, model, ...(effort ? { effort } : {}), startedAt: new Date(started).toISOString(), seconds: (finished - started) / 1000,
    exit: ended.code ?? ended.error, ...(ended.late ? { late: true } : {}),
    score: passed / checks.length, passed, checks: checks.length, perfect: passed === checks.length, missed: checks.filter((c) => !c.ok),
    ...usage,
    ...(usage.usd === undefined ? {} : { usd: usage.usd + (graph?.headlessUsd ?? 0) }),
    ...(arm === "mshr" ? { graph: graph ?? null } : {}),
  };
  writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  // 만든 것과 그래프의 기록을 남긴다. 채점을 고치면 다시 채점할 수 있다.
  cpSync(dir, join(out, "folder"), { recursive: true, filter: (path) => !/\/(\.git|cache|node_modules)$/.test(path) });
  rmSync(dir, { recursive: true, force: true });
  log(result);
  return result;
}
