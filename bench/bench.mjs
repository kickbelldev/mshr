#!/usr/bin/env node
/**
 * 같은 일을 에이전트에게 그냥 맡긴 것, mshr로 맡긴 것, mshr를 깔아만 둔 것을 견준다. 방법과 읽는 법은 README.md.
 *   node bench/bench.mjs run --agent codex --model <모델> --task one-bug --reps 1 --out ~/mshr-bench
 *   node bench/bench.mjs report --out ~/mshr-bench
 *   node bench/bench.mjs choose --agent claude --model <모델> --about a.txt,b.txt --reps 2 --out ~/mshr-choices   스킬의 설명을 바꿔 가며, 쓸지 고르는 것만 본다
 *   node bench/bench.mjs regrade --out ~/mshr-bench   채점을 고친 뒤 남겨 둔 폴더를 다시 채점한다
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AGENTS, ARMS, layTools } from "./lib/arms.mjs";
import { CHOICES, TIMED } from "./choices.mjs";
import { choose, describe } from "./lib/choose.mjs";
import { here } from "./lib/files.mjs";
import { report, resultsIn } from "./lib/report.mjs";
import { nameOf, runOnce, startOf } from "./lib/run.mjs";
import { TASKS as GRADED } from "./tasks/index.mjs";

/** --task를 주지 않으면 채점하는 과제만 돌린다. */
const TASKS = { ...GRADED, ...TIMED };

const { positionals: [command = "help"], values: o } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string" }, model: { type: "string" }, effort: { type: "string" },
    task: { type: "string" }, arm: { type: "string", default: Object.keys(ARMS).join(",") },
    reps: { type: "string", default: "1" }, usd: { type: "string" }, mshr: { type: "string" }, from: { type: "string" }, about: { type: "string" }, out: { type: "string", default: join(homedir(), "mshr-bench") },
  },
});
const at = (path) => resolve(path.replace(/^~(?=\/)/, homedir()));
const results = at(o.out);
const from = o.from ? o.from.split(",").map(at) : [];
const die = (text) => { console.error(text); process.exit(1); };
const which = (name) => { try { return execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(); } catch { return die(`${name} is not on PATH`); } };

/** 방식의 순서를 차례마다 바꾼다: 그날의 느림이 한쪽에만 쌓이지 않게. 이어지는 일은 앞 일의 결과가 없으면 앞 일부터 돌린다. */
function cells() {
  const tasks = o.task?.split(",") ?? Object.keys(GRADED);
  const arms = o.arm.split(",");
  for (const t of tasks) if (!TASKS[t]) die(`no such task: ${t} (${Object.keys(TASKS).join(", ")})`);
  for (const a of arms) if (!ARMS[a]) die(`no such arm: ${a} (${Object.keys(ARMS).join(", ")})`);
  return Array.from({ length: Number(o.reps) }, (_, i) => i + 1).flatMap((rep) => tasks.flatMap((task, t) => ((rep + t) % 2 ? arms : [...arms].reverse()).map((arm) => ({ agent: o.agent, task, arm, rep }))))
    .flatMap((cell) => (TASKS[cell.task].after && !startOf(cell, TASKS[cell.task], [results, ...from]) ? [{ ...cell, task: TASKS[cell.task].after }, cell] : [cell]));
}

/** 진짜 에이전트를 부를 자리를 만들고, 끝나면 치운다. */
async function withPlace(results, use) {
  if (!AGENTS[o.agent]) die(`--agent must be one of ${Object.keys(AGENTS).join(", ")}`);
  if (!o.model) die("--model is needed, so that both ways use the same one");
  // macOS의 $TMPDIR은 주소가 길어 그 안에 소켓을 못 만들 수 있고 /tmp는 이어 놓은 주소다. 짧은 진짜 주소를 쓴다. Codex도 /tmp에는 쓸 수 있다.
  const base = mkdtempSync(join(realpathSync("/tmp"), "jobs-"));
  const place = { results, work: join(base, "work"), tools: join(base, "tools"), state: join(base, "state"), temp: join(base, "temp"), programs: { node: process.execPath, [o.agent]: which(o.agent) } };
  mkdirSync(results, { recursive: true });
  layTools(place, resolve(o.mshr ?? join(here(import.meta.url), "..")));
  try { await use(place); } finally { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

const run = () => withPlace(results, async (place) => {
  let spent = 0;
  for (const cell of cells()) {
    const done = join(results, nameOf(cell), "result.json");
    if (existsSync(done) && !JSON.parse(readFileSync(done, "utf8")).broken) { console.log(`${nameOf(cell)}: already done`); continue; }
    if (o.usd && spent >= Number(o.usd)) { console.log(`stopped: spent $${spent.toFixed(2)} of $${o.usd}`); break; }
    console.log(`${nameOf(cell)}: started ${new Date().toLocaleTimeString("en-GB")}`);
    const r = await runOnce(cell, TASKS[cell.task], { place, model: o.model, effort: o.effort, from });
    spent += r.usd ?? 0;
    console.log(`${nameOf(cell)}: ${Math.round(r.seconds)}s, ${r.passed}/${r.checks} checks${r.usd === undefined ? "" : `, $${r.usd.toFixed(2)}`}, tokens ${JSON.stringify(r.tokens)}${r.refused.length ? `, ${r.refused.length} refused` : ""}${r.usedGraph === undefined ? "" : r.usedGraph ? `, ${r.graph.nodes} nodes` : ", no graph"}`);
    if (r.broken) { console.log(`stopped: ${r.broken}`); process.exitCode = 1; break; }
  }
});

/** 설명마다 결과 폴더를 따로 둔다. --about이 없으면 지금 설명(now)만 본다. */
async function chooseAll() {
  const names = o.task?.split(",") ?? Object.keys(CHOICES);
  for (const name of names) if (!CHOICES[name]) die(`no such choice: ${name} (${Object.keys(CHOICES).join(", ")})`);
  const abouts = o.about ? o.about.split(",").map((path) => [basename(path).replace(/\.\w+$/, ""), readFileSync(at(path), "utf8")]) : [["now"]];
  for (const [label, text] of abouts) await withPlace(join(results, label), async (place) => {
    if (text) describe(place, text);
    for (let rep = 1; rep <= Number(o.reps); rep++) for (const name of names) {
      if (existsSync(join(place.results, `${o.agent}-${name}-${rep}`, "choice.json"))) continue;
      const r = await choose({ agent: o.agent, name, choice: CHOICES[name], rep }, { place, model: o.model, effort: o.effort });
      console.log(`${label} ${name} ${rep}: ${r.read ? "read the skill" : "did not read the skill"}, ${r.chose} (wanted ${r.wants}), ${Math.round(r.seconds)}s${r.error ? `, ${r.error}` : ""}`);
    }
  });
}

async function regrade() {
  for (const r of resultsIn(results)) {
    const at = join(results, nameOf(r));
    const checks = await TASKS[r.task].grade(join(at, "folder"), r.rep);
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(join(at, "result.json"), `${JSON.stringify({ ...r, score: passed / checks.length, passed, checks: checks.length, perfect: passed === checks.length, missed: checks.filter((c) => !c.ok) }, null, 2)}\n`);
    console.log(`${nameOf(r)}: ${r.passed}/${r.checks} → ${passed}/${checks.length}`);
  }
}

if (command === "run") await run();
else if (command === "choose") await chooseAll();
else if (command === "regrade") await regrade();
else if (command === "report") console.log(report(resultsIn(results), TASKS, ARMS));
else console.log(readFileSync(new URL(import.meta.url), "utf8").match(/\/\*\*([^]*?)\*\//)[1].replace(/^ \* ?/gm, "").trim());
