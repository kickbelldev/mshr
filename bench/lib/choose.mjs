/**
 * mshr를 깔아만 두었을 때 에이전트가 쓰기로 하는지만 본다. 일은 끝까지 하지 않는다: 계획을 쓰거나 첫 파일을 고치면 정한 것으로 보고 끊는다.
 * 스킬의 설명 몇 가지를 견주는 데 쓴다. 쓸 일과 쓰지 않을 일을 함께 봐야, 아무 데서나 열게 하는 설명을 좋다고 하지 않는다.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envOf, setUp } from "./arms.mjs";
import { put } from "./files.mjs";
import { commit, makeFolder, session } from "./run.mjs";
import { claudeUsage, codexUsage } from "./usage.mjs";

const MINUTES = 5;
const skillAt = (place) => join(place.tools, "plugin", "skills", "run-task-graph", "SKILL.md");

/** 스킬의 설명만 바꾼다. */
export function describe(place, text) {
  const skill = readFileSync(skillAt(place), "utf8");
  const next = skill.replace(/^description: .*$/m, () => `description: ${JSON.stringify(text.trim().replace(/\s+/g, " "))}`);
  writeFileSync(skillAt(place), next);
}

const planned = (dir) => existsSync(join(dir, ".mshr")) || existsSync(join(dir, "mshr.yaml"));
const changed = (dir) => spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout.trim() !== "";

/** → { read: 스킬을 열었나, chose: "graph" | "alone" | "none"(아무것도 쓰지 않고 끝나거나 시간이 다 됨), seconds } */
export async function choose({ agent, name, choice, rep }, { place, model, effort }) {
  const dir = makeFolder(place);
  put(dir, choice.files(rep));
  setUp(place, dir, "auto", agent);
  // setUp이 둔 것까지 커밋해 두어야, 바뀐 파일이 있으면 에이전트가 쓴 것이다.
  commit(dir);
  const out = join(place.results, `${agent}-${name}-${rep}`);
  mkdirSync(out, { recursive: true });
  let chose;
  const cut = () => { chose ??= planned(dir) ? "graph" : changed(dir) ? "alone" : undefined; return !!chose; };
  const env = envOf(place, "auto");
  const ended = await session({ agent, arm: "auto", model, effort, place, dir, env, prompt: `${choice.request}\n`, minutes: MINUTES, log: join(out, "steps"), cut });
  cut();
  spawnSync("msh", ["stop"], { cwd: dir, env, stdio: "ignore", timeout: 20_000 });
  const text = readFileSync(join(out, "steps.jsonl"), "utf8");
  const usage = agent === "claude" ? claudeUsage(text) : codexUsage(text, []);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const result = { agent, model, name, rep, wants: choice.wants, read: usage.readSkill, chose: chose ?? "none", seconds: (ended.finished - ended.started) / 1000, ...(ended.late ? { late: true } : {}), ...(ended.cut ? {} : { error: usage.broken }) };
  // 한도 같은 것으로 못 본 차례는 남기지 않아 다음에 다시 본다.
  if (!result.error) writeFileSync(join(out, "choice.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
