import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyze } from "./lib/analyze.mjs";
import { layTools } from "./lib/arms.mjs";
import { choose, describe as describeSkill } from "./lib/choose.mjs";
import { put } from "./lib/files.mjs";
import { report } from "./lib/report.mjs";
import { runOnce } from "./lib/run.mjs";
import { claudeUsage, codexThreads, codexUsage } from "./lib/usage.mjs";
import { TASKS } from "./tasks/index.mjs";

const temp = () => mkdtempSync(join(tmpdir(), "bench-"));
const lines = (...list) => list.map((l) => JSON.stringify(l)).join("\n");

describe.each(Object.entries(TASKS))("%s", (_, task) => {
  it("gives the reference every point and the untouched folder less", async () => {
    for (const seed of [1, 2, 3]) {
      const dir = temp();
      // 이어지는 일은 앞 일의 정답이 든 폴더에서 시작한다.
      if (task.after) put(dir, { ...TASKS[task.after].files(seed), ...TASKS[task.after].reference(seed) });
      put(dir, task.files(seed));
      expect((await task.grade(dir, seed)).every((c) => c.ok)).toBe(false);
      put(dir, task.reference(seed));
      expect((await task.grade(dir, seed)).filter((c) => !c.ok)).toEqual([]);
      if (task.kind === "code") break; // 씨앗에 따라 달라지지 않는다
    }
  });
  it("makes the same work from the same seed", () => expect(task.files(2)).toEqual(task.files(2)));
});

it("splits the time of a graph run into working, waiting for the lead and waiting after a failure", () => {
  const at = (s) => new Date(1_800_000_000_000 + s * 1000).toISOString();
  const graph = { version: 1, nodes: { a: { agent: "a" }, b: { agent: "b" }, check: { run: "x", needs: ["a", "b"] } } };
  const claim = (id, token, s) => ({ type: "claim", id, token, client: "claude-code", ts: at(s) });
  const done = (id, token, s, status = "succeeded") => ({ type: "finish", id, claim: token, status, key: id, exitCode: 0, outputHash: `${id}${s}`, summary: id, ts: at(s) });
  const events = [
    { type: "plan", planId: "00000000-0000-0000-0000-000000000001", graph, ts: at(10) },
    { type: "ready", id: "a", key: "a", ts: at(11) }, { type: "ready", id: "b", key: "b", ts: at(11) },
    claim("a", "t1", 20), claim("b", "t2", 20), done("a", "t1", 30), done("b", "t2", 40),
    { type: "start", id: "check", key: "check", ts: at(40) }, { type: "finish", id: "check", key: "check", status: "failed", exitCode: 1, outputHash: "x", summary: "no", ts: at(42) },
    { type: "patch", ops: [{ op: "rerun", id: "a" }], graph, reset: ["a", "check"], force: ["a"], ts: at(50) },
    { type: "ready", id: "a", key: "a", ts: at(50) }, claim("a", "t3", 55), done("a", "t3", 60),
    { type: "start", id: "check", key: "check2", ts: at(60) }, { type: "finish", id: "check", key: "check2", status: "succeeded", exitCode: 0, outputHash: "y", summary: "ok", ts: at(61) },
  ];
  expect(analyze([events], 1_800_000_000_000, 1_800_000_070_000)).toMatchObject({
    nodes: 3, agentNodes: 2, planning: 20, working: 28, waitingForLead: 5, waitingAfterFailure: 8, wrapUp: 9, agentRuns: 3, failedChecks: 1, reruns: 1, rerunSeconds: 5, unpromptedReruns: 0, longestChain: 23,
  });
});

it("reads the last total of claude, subagents included", () => {
  const message = (id, n, parent) => ({ type: "assistant", parent_tool_use_id: parent ?? null, message: { id, usage: { input_tokens: n }, content: [] } });
  const result = (usd, more) => ({ type: "result", is_error: false, total_cost_usd: usd, modelUsage: { m: { inputTokens: usd * 10, outputTokens: 1, cacheReadInputTokens: 2, cacheCreationInputTokens: 3, costUSD: usd } }, permission_denials: [], ...more });
  expect(claudeUsage(lines(message("1", 30), message("1", 30), message("2", 10, "call"), result(1), result(2)))).toMatchObject({ finished: true, usd: 2, tokens: { input: 23, cached: 2, output: 1 }, leadTurns: 1, workerTurns: 1, leadShare: 0.75 });
  expect(claudeUsage(lines(result(0, { is_error: true, result: "You've hit your usage limit" }))).broken).toMatch(/limit/);
  expect(claudeUsage(lines(result(3, { is_error: true, subtype: "error_max_budget_usd", errors: ["Reached maximum budget"] }))).broken).toBeUndefined();
  expect(claudeUsage("").broken).toBe("no result");
});

it("adds up the threads of codex", () => {
  const thread = (source, ...totals) => [{ type: "session_meta", payload: { cwd: "/x", source } }, ...totals.map((n) => ({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: n, cached_input_tokens: n / 2, output_tokens: 1 } } } }))];
  expect(codexUsage(lines({ type: "turn.completed" }), [thread("exec", 10, 60), thread({ subagent: {} }, 20)])).toMatchObject({ finished: true, tokens: { input: 40, cached: 40, output: 2 }, leadTurns: 2, workerTurns: 1, leadShare: 0.75, subagents: 1 });
});

it("leaves out the session that was cut off just before in the same folder", () => {
  const home = temp();
  const thread = (name, time, cwd = "/x") => put(home, { [`sessions/2027/01/02/rollout-${name}.jsonl`]: lines({ timestamp: time, type: "session_meta", payload: { cwd, name } }) });
  thread("first", "2027-01-02T00:00:00.000Z");
  thread("second", "2027-01-02T00:05:00.100Z");
  thread("other", "2027-01-02T00:05:00.100Z", "/y");
  expect(codexThreads("/x", Date.parse("2027-01-02T00:05:00.000Z"), home).map(([meta]) => meta.payload.name)).toEqual(["second"]);
});

/** 진짜 모델 대신 정답을 옮겨 적는 claude. mshr 방식일 때는 진짜 msh로 그래프를 돌린다. */
const FAKE = `#!${process.execPath}
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const prompt = (await Array.fromAsync(process.stdin)).join("");
const mshr = prompt.includes("run-task-graph");
const out = (e) => console.log(JSON.stringify(e));
out({ type: "system", subtype: "init", model: "fake", plugins: process.argv.includes("--plugin-dir") ? [{ name: "mshr" }] : [], skills: [] });
const installed = process.argv.includes("--plugin-dir");
if (mshr && !installed) throw new Error("asked for mshr without it");
if (spawnSync("msh", ["--version"]).error === undefined !== installed) throw new Error("msh should be there only with the plugin");
const code = process.env.FAKE_ANSWER;
if (mshr) {
  const msh = (...a) => execFileSync("msh", a, { encoding: "utf8" });
  writeFileSync("mshr.yaml", JSON.stringify({ version: 1, nodes: { fix: { agent: "Fix it." }, test: { run: "node --test", needs: ["fix"] } } }));
  msh("plan"); msh("run"); msh("wait");
  const { task } = JSON.parse(msh("next", "fix", "--client", "claude-code", "--json"));
  writeFileSync("src/paginate.mjs", code);
  msh("done", "fix", "--claim", task.claim, "--summary", "fixed");
  msh("wait");
} else writeFileSync("src/paginate.mjs", code);
out({ type: "result", is_error: false, total_cost_usd: 0.5, modelUsage: {}, permission_denials: [] });
`;

it("runs every way from start to finish with a fake agent", async () => {
  const [bin, out] = [temp(), temp()];
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  writeFileSync(join(bin, "claude"), FAKE);
  chmodSync(join(bin, "claude"), 0o755);
  // 사용자가 깔아 둔 msh는 어느 방식에도 보이지 않아야 한다.
  mkdirSync(join(bin, "old"));
  writeFileSync(join(bin, "old", "msh"), "#!/bin/sh\necho old\n", { mode: 0o755 });
  const env = { ...process.env, PATH: [bin, join(bin, "old"), process.env.PATH].join(delimiter), FAKE_ANSWER: TASKS["one-bug"].reference()["src/paginate.mjs"] };
  const bench = (...args) => promisify(execFile)(process.execPath, [join(import.meta.dirname, "bench.mjs"), ...args, "--out", out], { env });
  await bench("run", "--agent", "claude", "--model", "fake", "--task", "one-bug");
  const read = (arm) => JSON.parse(readFileSync(join(out, `claude-one-bug-${arm}-1`, "result.json"), "utf8"));
  expect(read("solo")).toMatchObject({ perfect: true, usd: 0.5, sawMshr: false });
  expect(read("mshr")).toMatchObject({ perfect: true, sawMshr: true, usedGraph: true, graph: { nodes: 2, agentNodes: 1, agentRuns: 1, reused: 0, state: "done" } });
  expect(read("auto")).toMatchObject({ perfect: true, sawMshr: true, usedGraph: false, graph: null });
  expect((await bench("run", "--agent", "claude", "--model", "fake", "--task", "one-bug")).stdout.match(/already done/g)).toHaveLength(3);
  const report = (await bench("report")).stdout;
  expect(report).toContain("| 작은 버그 하나 고치기 | mshr로 맡김 | 1 |");
  expect(report).toContain("| 작은 버그 하나 고치기 | 1 | 아니요 | 아니요 |");
}, 60_000);

const place = (agent, text) => {
  const base = temp();
  mkdirSync(join(base, "bin"));
  writeFileSync(join(base, "bin", "package.json"), '{"type":"module"}');
  writeFileSync(join(base, "bin", agent), `#!${process.execPath}\n${text}`, { mode: 0o755 });
  const at = { results: join(base, "results"), work: join(base, "work"), tools: join(base, "tools"), state: join(base, "state"), temp: join(base, "temp"), programs: { [agent]: join(base, "bin", agent) } };
  layTools(at, join(import.meta.dirname, ".."));
  vi.stubEnv("PATH", [join(base, "bin"), process.env.PATH].join(delimiter));
  return at;
};
const END = 'console.log(JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.1, modelUsage: {}, permission_denials: [] }));';
const toy = (more) => ({ request: "first", minutes: 1, files: () => ({ "a.txt": "a" }), grade: (dir) => [{ name: "b", ok: existsSync(join(dir, "b.txt")) }], ...more });
afterEach(() => vi.unstubAllEnvs());

it("cuts a session off and lets a new one go on in the same folder", async () => {
  const at = place("claude", `import { existsSync, writeFileSync } from "node:fs";
const prompt = (await Array.fromAsync(process.stdin)).join("");
if (prompt.includes("go on")) { if (existsSync("half.txt")) writeFileSync("b.txt", "b"); ${END} }
else { writeFileSync("half.txt", ""); setInterval(() => {}, 1000); }`);
  const r = await runOnce({ agent: "claude", task: "t", arm: "solo", rep: 1 }, toy({ cut: (dir) => existsSync(join(dir, "half.txt")), resume: "go on" }), { place: at, model: "fake" });
  expect(r).toMatchObject({ perfect: true, before: { cut: true }, usd: 0.1 });
}, 20_000);

it("starts a follow-up from the finished folder of the same way, with only the user's change uncommitted", async () => {
  const at = place("claude", `import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
if (!existsSync("b.txt")) writeFileSync("b.txt", "b");
else writeFileSync("seen.txt", execFileSync("git", ["status", "--porcelain"]));
${END}`);
  const cell = { agent: "claude", arm: "solo", rep: 1 };
  const next = toy({ after: "first", files: () => ({ "a.txt": "changed" }) });
  await expect(runOnce({ ...cell, task: "next" }, next, { place: at, model: "fake" })).rejects.toThrow("goes on from first");
  await runOnce({ ...cell, task: "first" }, toy(), { place: at, model: "fake" });
  await runOnce({ ...cell, task: "next" }, next, { place: at, model: "fake" });
  expect(readFileSync(join(at.results, "claude-next-solo-1", "folder", "seen.txt"), "utf8")).toBe(" M a.txt\n");
}, 20_000);

it("sees that Codex read the skill, also when it opens all skills at once", () => {
  const ran = (command) => codexUsage([{ type: "item.completed", item: { type: "command_execution", command } }, { type: "turn.completed" }].map((e) => JSON.stringify(e)).join("\n"), []).readSkill;
  expect(ran("sed -n '1,200p' .agents/skills/*/SKILL.md")).toBe(true);
  expect(ran("cat .agents/skills/run-task-graph/SKILL.md")).toBe(true);
  expect(ran("ls .agents/skills")).toBe(false);
});

it("counts the time before the cut in the time of an interrupted piece of work", () => {
  const r = { agent: "claude", model: "m", task: "t", arm: "solo", rep: 1, seconds: 60, before: { seconds: 70, cut: true }, usd: 1, tokens: {}, score: 1, perfect: true, missed: [] };
  expect(report([r], { t: { title: "일" } }, { solo: { title: "그냥" } })).toContain("| 일 | 그냥 | 1 | 2분 10초 |");
});

it("stops as soon as the agent has chosen, and lets another description be tried", async () => {
  const at = place("claude", `import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const skill = readFileSync(join(process.argv[process.argv.indexOf("--plugin-dir") + 1], "skills/run-task-graph/SKILL.md"), "utf8");
execFileSync("msh", ["context"]); execFileSync("msh", ["skills"]);
if (/^description: "Split \\\\"big\\\\" work"$/m.test(skill)) {
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "mshr:run-task-graph" } }] } }));
  writeFileSync("mshr.yaml", "");
} else writeFileSync("b.txt", "b");
setInterval(() => {}, 1000);`);
  const ask = (rep) => choose({ agent: "claude", name: "t", rep, choice: { wants: "graph", request: "go", files: () => ({ "a.txt": "a" }) } }, { place: at, model: "fake" });
  expect(await ask(1)).toMatchObject({ read: false, chose: "alone" });
  describeSkill(at, 'Split "big"\n work\n');
  expect(await ask(2)).toMatchObject({ read: true, chose: "graph" });
}, 20_000);
