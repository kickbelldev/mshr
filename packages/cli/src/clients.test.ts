import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopRun, Store } from "@mshr/core";
import { parse } from "yaml";
import { CLIENT_ENV, detectClient, detectClients, leadClientOf, stripClientEnv } from "./connectors.js";
import { tempDir } from "./testdir.js";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let dir: string;
// 클라이언트를 짐작하는 환경 변수는 지운다 (이 테스트를 Claude Code나 Codex 안에서 돌려도 같게).
const env = () => {
  const e = { ...process.env };
  for (const k of [...CLIENT_ENV, "MSHR_ROOT", "MSHR_GRAPH", "MSHR_T3_PROVIDER", "MSHR_T3_MODEL"]) delete e[k];
  return e;
};
const msh = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: env() });

beforeEach(() => {
  dir = tempDir("mshr-clients-");
});
afterEach(() => {
  // 백그라운드 워커가 끝날 때까지 기다린 뒤 지운다 (쓰는 중이면 ENOTEMPTY).
  const pidFile = join(dir, ".mshr", "worker.pid");
  for (const until = Date.now() + 8_000; existsSync(pidFile) && Date.now() < until; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** 서브에이전트가 받은 짧은 말의 명령을 다른 폴더와 다른 그래프 환경에서 불러 할 일 전부를 꺼낸다. */
const taskIn = (brief: string) => spawnSync(brief.split("\n").at(-1)!.replace(/^msh /, `"${process.execPath}" "${CLI}" `), { shell: true, cwd: "/", encoding: "utf8", env: { ...env(), MSHR_GRAPH: "other" } }).stdout;

/** 두 작업을 맡긴 뒤, 작업마다 프롬프트에 적힌 명령. 다른 폴더와 다른 그래프 환경에서 부른다. */
function startTwoWorkers() {
  writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { title: Write the API, agent: "do a" }\n  b: { title: Write the client, agent: "do b" }\n`);
  msh("plan");
  msh("run");
  for (let i = 0; i < 100 && (msh("status").match(/ready/g) ?? []).length < 3; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  const { tasks } = JSON.parse(msh("next", "--all", "--client", "claude-code", "--json"));
  const shell = (command: string, input: Record<string, string> = {}) => {
    const full = Object.entries(input).reduce((s, [k, v]) => s.replaceAll(k, v), command).replace(/^msh /, `"${process.execPath}" "${CLI}" `);
    return spawnSync(full, { shell: true, cwd: "/", encoding: "utf8", env: { ...env(), MSHR_GRAPH: "other" } });
  };
  return tasks.map((t: { id: string; claim: string; dispatch: { prompt: string } }) => {
    const prompt = taskIn(t.dispatch.prompt);
    const line = (label: string) => prompt.split("\n").find((l) => l.startsWith(`- ${label}: `))!.slice(label.length + 4).replace(/   \(.*$/, "");
    return {
      ...t,
      ask: (to: string, text: string) => shell(line("ask the lead").replace("ask lead", `ask ${to}`), { "...": text, "--wait": "--wait --timeout 1" }),
      inbox: () => shell(line("read messages and see which steps are being worked on now")),
      tell: (to: string, text: string) => shell(line("tell without waiting").replace("tell lead", `tell ${to}`), { "...": text }),
      done: () => shell(line("done"), { "...": "ok" }),
      run: shell,
    };
  });
}

describe("subagents talking through msh", () => {
  it("carries a question to the lead and the answer back, using only the commands in the prompt", () => {
    const [a] = startTwoWorkers();
    const asked = a.ask("user", "Drop Node 20?");
    expect(asked.stdout).toContain("no answer yet to m1 (asked user)");
    const waited = msh("wait", "--timeout", "5");
    expect(waited).toContain("a worker has a message for you");
    expect(waited).toContain("question from a (m1): Drop Node 20?\n  ask the user this, then pass on what they answered: msh answer m1");
    expect(waited).toMatch(/a\s+claimed\s+Write the API · claude-code subagent, waiting for an answer from the user/);
    expect(waited).not.toContain(a.claim);
    expect(JSON.parse(msh("status", "--json")).questions).toMatchObject([{ id: "m1", from: "a", user: true }]);
    expect(msh("answer", "m1", "Yes, 24 only")).toContain("answered a's question m1");
    expect(a.inbox().stdout).toContain('answer from lead to your question "Drop Node 20?" (m1):\nYes, 24 only\nbeing worked on now: b (Write the client)');
  });

  it("lets two subagents ask and answer each other", () => {
    const [a, b] = startTwoWorkers();
    a.ask("b", "What does parse return?");
    const got = b.inbox().stdout as string;
    expect(got).toContain("question from a (m1):\nWhat does parse return?");
    // 받은 질문에 적힌 명령을 그대로 부른다.
    const command = got.split("\n").find((l) => l.includes("it is waiting for you: "))!.split("waiting for you: ")[1]!;
    expect(b.run(command, { "...": "a list" }).status).toBe(0);
    expect(a.inbox().stdout).toContain("answer from b");
    expect(msh("wait", "--timeout", "0")).toContain("timeout");
    // 알리지 못한 채 끝내지 않는다.
    a.tell("all", "parse now returns a map");
    const held = b.done();
    expect(held.status).toBe(1);
    expect(held.stdout).toContain("b is not finished yet");
    expect(held.stdout).toContain("parse now returns a map");
    expect(b.done().status).toBe(0);
  });

  it("puts a step back until the answer comes", () => {
    const [a, b] = startTwoWorkers();
    b.done();
    a.ask("lead", "v1 or v2?");
    expect(a.run(`msh -C "${dir}" -g main hand-back a --claim ${a.claim}`).stdout).toContain("a goes back to the graph");
    expect(a.done().stderr).toContain("no longer assigned to you");
    expect(msh("next", "--all", "--client", "claude-code")).toContain("question from a (m1): v1 or v2?");
    expect(msh("answer", "m1", "v2")).toContain("a can start again");
    const [again] = JSON.parse(msh("next", "--all", "--client", "claude-code", "--json")).tasks;
    expect(taskIn(again.dispatch.prompt)).toContain("Answer from the lead: v2");
  });

  it("explains wrong calls", () => {
    const [a] = startTwoWorkers();
    expect(a.ask("nobody", "x").stderr).toContain('no agent step "nobody"');
    expect(() => msh("ask", "lead", "x")).toThrow(/usage: msh ask lead\|user/);
    expect(() => msh("tell", "lead", "x")).toThrow(/you are the lead/);
  });
});

describe("client connectors", () => {
  it("hands every ready lead node to subagents that finish it from anywhere", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { agent: "do a", model: deep }\n  b: { agent: "do b" }\n  after: { run: "echo after", needs: [a, b] }\n`);
    msh("plan");
    msh("run");
    // 노드가 준비될 때까지 (워커가 ready로 표시한다)
    for (let i = 0; i < 100 && !msh("status").includes("ready"); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    expect(() => msh("next", "--all")).toThrow(/--client t3code\|claude-code\|codex\|antigravity/);
    expect(() => msh("next", "--all", "--client", "constructor")).toThrow(/unknown client/);
    const next = (...args: string[]) => JSON.parse(msh("next", "--all", "--client", "claude-code", "--json", ...args));
    expect(() => next("--limit", "1.5")).toThrow(/non-negative integer/);
    expect(next("--limit", "0").tasks).toEqual([]);
    expect(() => next("--subagent", " ")).toThrow(/needs a subagent type/);
    const out = next("--limit", "1", "--subagent", "mshr:mshr-step");
    expect(out.tasks[0].dispatch.subagent_type).toBe("mshr:mshr-step");
    expect(out.tasks).toHaveLength(1);
    expect(msh("status")).toMatch(/b\s+ready/);
    out.tasks.push(...next().tasks);
    expect(out.tasks.map((t: { id: string }) => t.id).sort()).toEqual(["a", "b"]);
    const a = out.tasks.find((t: { id: string }) => t.id === "a");
    expect(a.dispatch).toMatchObject({ tool: "Agent", model: "opus", run_in_background: true });
    // --subagent 없이 받은 작업은 짐작하지 않고 general-purpose (플러그인 등록 여부는 리드만 안다).
    expect(out.tasks[1].dispatch.subagent_type).toBe("general-purpose");
    expect(out.hint).toContain("Agent");
    expect(out.hint).toContain("Supply the required JSON");
    expect(out.hint).toContain("If all slots are busy, wait for a subagent to finish");
    expect(msh("status")).toMatch(/a\s+claimed\s+claude-code subagent:/);

    // 서브에이전트가 프롬프트의 명령 그대로를 다른 폴더, 다른 그래프 환경에서 부른다.
    for (const t of out.tasks) {
      const done = taskIn(t.dispatch.prompt).split("\n").find((l) => l.startsWith("- done: "))!.slice("- done: ".length);
      const elsewhere = join(dir, "..");
      const r = spawnSync("sh", ["-c", `msh() { "$NODE" "$ENTRY" "$@"; }; ${done.replace('"..."', `"did ${t.id}"`)}`], {
        cwd: elsewhere, encoding: "utf8", env: { ...env(), NODE: process.execPath, ENTRY: CLI, MSHR_GRAPH: "other" },
      });
      expect(r.stderr).toBe("");
    }
    msh("wait", "--timeout", "20");
    expect(msh("status")).toMatch(/after\s+succeeded/);
  });

  it("releases only the returned project, graph and claim", () => {
    writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n');
    const next = (graph: string) => JSON.parse(msh("-g", graph, "next", "--all", "--client", "t3code", "--json")).tasks[0];
    for (const graph of ["main", "review"]) {
      msh("-g", graph, "plan");
      msh("-g", graph, "run");
      msh("-g", graph, "wait", "--timeout", "10");
    }
    const other = next("main");
    const task = next("review");
    const release = () => execFileSync("sh", ["-c", `msh() { "$NODE" "$ENTRY" "$@"; }; ${task.releaseCommand}`], {
      cwd: join(dir, ".."), env: { ...env(), NODE: process.execPath, ENTRY: CLI, MSHR_GRAPH: "main" }, encoding: "utf8",
    });
    expect(release()).toContain("released a");
    const replacement = next("review");
    expect(release()).toContain("nothing to release");
    msh("-g", "review", "done", "a", "--claim", replacement.claim, "--summary", "new assignment");
    msh("-g", "main", "done", "a", "--claim", other.claim, "--summary", "other graph");
  });

  it("tells the lead to stop the earlier subagent when a held node is rerun", () => {
    writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n  b: { agent: "do b" }\n');
    msh("plan");
    msh("run", "--foreground");
    const next = (...args: string[]) => JSON.parse(msh("next", ...args, "--client", "claude-code", "--json"));
    expect(next("--all").hint).not.toContain("stopFirst");
    const edit = JSON.parse(msh("rerun", "a", "--note", "redo", "--json"));
    expect(edit).toMatchObject({ released: ["a"], stopFirst: expect.stringContaining("Work on a may still be going on") });
    msh("run", "--foreground");
    expect(msh("task", "a")).toContain("stop first: A claude-code subagent");
    const again = next("--all");
    expect(again.tasks).toMatchObject([{ id: "a", stopFirst: expect.stringContaining("stop it before you start this one") }]);
    expect(again.hint).toMatch(/^First follow stopFirst for a\. /);
    expect(msh("rerun", "b")).toMatch(/claims released: b \[claude-code subagent\]\. Work on b may still be going on/);
    msh("run", "--foreground");
    expect(next("b").task.stopFirst).toContain("claude-code subagent");
  });

  it("tells the lead that the user stopped a step in the app, and to end its subagent", async () => {
    writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n  b: { agent: "do b" }\n');
    msh("plan");
    msh("run", "--foreground");
    msh("next", "--all", "--client", "claude-code");
    expect(spawnSync(process.execPath, [CLI, "stop", "a"], { cwd: dir, encoding: "utf8", env: env() }).stderr).toContain("take it back with msh release a");
    await stopRun(Store.open(dir), ["a"], "user");
    expect(msh("wait")).toMatch(/^a node failed[^]*✗ a +failed[^]*The user stopped this step in the mshr app\. If its claude-code subagent[^]* is still running, stop it now\. msh run leaves it stopped\. Do not rerun, replace or redo this step unless the user asks; then msh rerun a\./);
    expect(JSON.parse(msh("status", "--json")).nodes.a).toMatchObject({ status: "failed", stoppedBy: "user", note: expect.stringContaining("stop it now") });
    expect(msh("status")).not.toMatch(/stopped this step[^]*stopped this step/);
  });

  it("installs subagent definitions without overwriting edited ones", () => {
    expect(msh("connect")).toMatch(/claude-code .*\n\s+codex .*\n\s+antigravity /);
    expect(msh("connect", "claude-code")).toMatch(/written \.claude\/agents\/mshr-step\.md[\s\S]*Agent tool/);
    expect(msh("connect", "claude-code")).toMatch(/unchanged \.claude\/agents\/mshr-step\.md/);
    writeFileSync(join(dir, ".claude/agents/mshr-step.md"), "mine");
    expect(msh("connect", "claude-code")).toMatch(/kept \.claude\/agents\/mshr-step\.md/);
    expect(readFileSync(join(dir, ".claude/agents/mshr-step.md"), "utf8")).toBe("mine");
    msh("connect", "claude-code", "--replace");
    expect(readFileSync(join(dir, ".claude/agents/mshr-step.md"), "utf8")).toMatch(/^---\nname: mshr-step/);
    msh("connect", "codex");
    expect(readdirSync(join(dir, ".codex/agents")).sort()).toEqual(["mshr_step.toml", "mshr_step_deep.toml", "mshr_step_fast.toml"]);
    msh("connect", "antigravity");
    const agentDir = join(dir, ".agents/agents");
    expect(readdirSync(agentDir).sort()).toEqual(["mshr-step-deep.md", "mshr-step-fast.md", "mshr-step.md"]);
    for (const file of readdirSync(agentDir)) {
      const frontmatter = readFileSync(join(agentDir, file), "utf8").split("---\n")[1]!;
      expect(parse(frontmatter)).toMatchObject({
        name: file.slice(0, -3),
        subagent: true,
        tools: expect.arrayContaining(["run_command", "manage_task"]),
      });
    }
  });

  it("guesses the client from the session's environment", () => {
    expect(detectClient({ MSHR_CLIENT: "codex", CLAUDECODE: "1" })).toBe("codex");
    expect(detectClient({ MSHR_CLIENT: "", CLAUDECODE: "1" })).toBe("claude-code");
    expect(detectClient({ MSHR_CLIENT: "  ", CLAUDECODE: "1" })).toBe("claude-code");
    expect(detectClient({ CLAUDECODE: "1" })).toBe("claude-code");
    expect(detectClient({ CODEX_THREAD_ID: "t" })).toBe("codex");
    // T3 Code 스레드의 에이전트는 Claude Code/Codex 표시도 남긴다: T3가 먼저다.
    expect(detectClient({ T3CODE_THREAD_ID: "th", CLAUDECODE: "1" })).toBe("t3code");
    expect(detectClient({ T3CODE_THREAD_ID: "th", MSHR_CLIENT: "claude-code" })).toBe("claude-code");
    expect(detectClient({ ANTIGRAVITY_AGENT: "1" })).toBe("antigravity");
    expect(detectClient({})).toBeUndefined();
  });
});

it("detects all nested clients independently of the explicit override and strips only the markers", () => {
  const nested = Object.fromEntries(CLIENT_ENV.map(key => [key, "set"]));
  const source = { ...nested, MSHR_CLIENT: "codex", MSHR_MEMBER: "a" };
  expect(detectClient(source)).toBe("codex");
  expect(detectClients(source)).toEqual(["t3code", "claude-code", "codex", "antigravity"]);
  expect(leadClientOf(source)).toBe("claude-code");
  expect(stripClientEnv(source)).toEqual({ MSHR_MEMBER: "a" });
  expect(source.MSHR_CLIENT).toBe("codex");
});

it.each([
  ["claude-code", { tool: "Agent", subagent_type: "heavy", model: "opus" }, "Agent tool"],
  ["codex", { action: "spawn_agent", agent: "heavy", reasoning_effort: "high" }, "Spawn one subagent"],
  ["antigravity", { tool: "invoke_subagent", agent: "heavy", workspace: "inherit" }, "invoke_subagent"],
  ["t3code", { tool: "delegate_task", server: "t3-code" }, "end your turn"],
] as const)("hands off, releases and finishes a claim through %s", (client, shape, hint) => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a", model: deep }\n');
  msh("plan");
  msh("run", "--foreground");
  const t3 = client === "t3code";
  const next = (...args: string[]) => JSON.parse(msh("next", "--all", "--client", client, "--json",
    ...(t3 ? ["--provider", "codex"] : ["--subagent", "fast=quick,deep=heavy,default=regular"]), ...args));
  const out = next();
  const [task] = out.tasks;
  expect(out.client).toBe(client);
  expect(out.hint).toContain(hint);
  expect(out.hint).toContain("msh done");
  expect(task.dispatch).toMatchObject(shape);
  expect(task).not.toHaveProperty("prompt");
  expect(task.releaseCommand).toContain(`--claim ${task.claim}`);
  expect(task.dispatch.prompt ?? task.dispatch.message ?? task.dispatch.arguments.task).toContain(`--claim ${task.claim}`);
  for (const args of [["status"], ["show", "a"], ["map"]]) expect(msh(...args, "--json")).not.toContain(task.claim);
  if (t3) {
    expect(Object.keys(task.dispatch).sort()).toEqual(["arguments", "server", "tool"]);
    expect(task.dispatch.arguments.clientRequestId).not.toContain(task.claim);
  }
  msh("release", "a", "--claim", task.claim);
  const { task: single } = JSON.parse(msh("next", "a", "--client", client, "--json"));
  expect(single.dispatch.prompt ?? single.dispatch.message ?? single.dispatch.arguments.task).toContain(`--claim ${single.claim}`);
  msh("release", "a", "--claim", single.claim);
  const [again] = next(...(t3 ? ["--workflow"] : [])).tasks;
  if (t3) expect(again.dispatch.selection).toMatchObject({ instanceId: "codex" });
  msh("done", "a", "--claim", again.claim, "--summary", "finished");
  expect(msh("status")).toMatch(/a\s+succeeded/);
});

it("dispatches only the requested lead node and preserves the single-task contract", () => {
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, teams: { core: { owns: ["src/**"] } }, nodes: {
    first: { agent: "do first" },
    source: { run: "echo source" },
    target: { agent: "use source", needs: ["source"], result: "decision" },
    member: { agent: "member work", team: "core" },
    reviewer: { agent: "review", role: "qa" },
  } }));
  const graph = (...args: string[]) => msh("-g", "review", ...args);
  const next = (...args: string[]) => JSON.parse(graph("next", ...args, "--client", "codex", "--json"));
  graph("plan");
  graph("run", "--foreground");

  for (const id of ["missing", "member", "reviewer"]) expect(next(id).task).toBeNull();
  const { task, commands } = next("target");
  expect(task).toMatchObject({
    id: "target", instruction: "use source", result: "decision", claim: expect.any(String),
    upstream: [expect.objectContaining({ id: "source", status: "succeeded" })],
    dispatch: { action: "spawn_agent" },
  });
  expect(commands.done).toContain(`done target --claim ${task.claim}`);
  expect(commands.fail).toContain(`fail target --claim ${task.claim}`);
  expect(task.releaseCommand).toContain(`-g review release target --claim ${task.claim}`);
  // 리드는 짧은 말만 옮겨 쓰고, 할 일은 서브에이전트가 꺼낸다. 배정을 잃으면 꺼낼 수 없다.
  expect(task.dispatch.message).toMatch(/^You are running one step \("target"\)/);
  expect(task.dispatch.message).not.toContain("use source");
  expect(taskIn(task.dispatch.message)).toContain(`-g review done target --claim ${task.claim}`);
  expect(taskIn(task.dispatch.message)).toContain("## Task\nuse source\n\n## Results of the steps this depends on\n\n### source (succeeded)");
  expect(() => graph("task", "target", "--claim", "00000000-0000-4000-8000-000000000000")).toThrow(/target/);
  expect(next("target").task).toBeNull();
  const map = JSON.parse(graph("map", "--json"));
  expect(map.nodes).toContainEqual(expect.objectContaining({
    id: "target", claimedBy: "codex subagent",
    segments: expect.arrayContaining([expect.objectContaining({ kind: "work", by: "codex subagent" })]),
  }));
  expect(next().task.id).toBe("first");
  expect(next().task).toBeNull();
});

it("leaves a plain named next with the lead inside a client session", () => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n');
  msh("plan");
  msh("run", "--foreground");
  const { task, commands } = JSON.parse(execFileSync(process.execPath, [CLI, "next", "a", "--json"], {
    cwd: dir, encoding: "utf8", env: { ...env(), MSHR_CLIENT: "codex" },
  }));
  expect(task.instruction).toBe("do a");
  expect(task).not.toHaveProperty("dispatch");
  expect(commands.done).toContain(`done a --claim ${task.claim}`);
  expect(msh("status")).not.toContain("codex subagent");
});

it("rejects incompatible client flags before claiming a node", () => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n');
  msh("plan");
  msh("run", "--foreground");
  expect(() => msh("next", "--provider", "codex")).toThrow(/--provider requires next --all/);
  expect(() => msh("next", "--workflow")).toThrow(/--workflow requires next --all --client t3code/);
  expect(() => msh("next", "a", "--all", "--client", "codex")).toThrow(/--all/);
  expect(() => msh("next", "a", "--client", "constructor")).toThrow(/unknown client/);
  expect(() => msh("next", "--client", "codex", "--limit", "2")).toThrow(/--limit/);
  expect(() => msh("next", "--client", "t3code", "--provider", "p")).toThrow(/--provider/);
  expect(() => msh("next", "--client", "t3code", "--workflow")).toThrow(/--workflow/);
  expect(() => msh("next", "--client", "codex", "--subagent", "custom")).toThrow(/--subagent/);
  for (const flag of ["--model", "--team", "--as"]) {
    expect(() => msh("next", "a", "--client", "codex", flag, "deep")).toThrow(`does not accept ${flag}`);
  }
  expect(msh("status")).toMatch(/a\s+ready/);
  const next = (client: string, ...args: string[]) => msh("next", "--all", "--client", client, ...args);
  expect(() => next("codex", "--workflow")).toThrow(/--workflow is only used with --client t3code/);
  expect(() => next("codex", "--provider", "p")).toThrow(/--provider is only used with --client t3code/);
  expect(() => next("t3code", "--provider", " ")).toThrow(/provider instance id/);
  expect(() => next("t3code", "--subagent", "codex")).toThrow(/uses --provider/);
  expect(() => next("codex", "--subagent", "fast=quick,")).toThrow(/subagent/);
  expect(msh("status")).toMatch(/a\s+ready/);
});

it.each(["claude-code", "antigravity", "codex", "t3code"])("reports dropped model names only for limited model families in %s", client => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a", model: custom-model }\n');
  msh("plan");
  msh("run", "--foreground");
  const next = (...args: string[]) => msh("next", "--all", "--client", client, ...args);
  const [task] = JSON.parse(next("--json")).tasks;
  if (client === "claude-code" || client === "antigravity") {
    expect(task.notices).toEqual([expect.stringContaining("custom-model")]);
    msh("release", "a", "--claim", task.claim);
    expect(next()).toContain(`note: ${task.notices[0]}`);
  } else {
    expect(task).not.toHaveProperty("notices");
    expect(task.dispatch.model ?? task.dispatch.arguments.target.model).toBe("custom-model");
  }
});

it("selects T3 from nested markers and uses the underlying lead provider's effort option", () => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a", model: fast }\n');
  msh("plan");
  msh("run", "--foreground");
  const out = JSON.parse(execFileSync(process.execPath, [CLI, "next", "--all", "--json"], {
    cwd: dir, encoding: "utf8", env: { ...env(), T3CODE_THREAD_ID: "t3", CLAUDECODE: "enabled" },
  }));
  expect(out.client).toBe("t3code");
  expect(out.tasks[0].dispatch.arguments.target).toEqual({ options: [{ id: "effort", value: "low" }] });
});

it("tells the lead to hand out the other ready steps before doing one itself", () => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: { agent: "do a" }\n  b: { agent: "do b" }\n  c: { agent: "do c" }\n');
  msh("plan");
  msh("run", "--foreground");
  expect(msh("next", "b")).toMatch(/also ready, and can run at the same time: a, c\..* before you start on b: msh next --all --json/);
  expect(JSON.parse(msh("next", "--all", "--client", "codex", "--json")).tasks).toHaveLength(2);
  msh("rerun", "a");
  msh("run", "--foreground");
  expect(JSON.parse(msh("next", "a", "--json"))).not.toHaveProperty("alsoReady");
});

describe("workers that take the next step themselves", () => {
  const until = (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  };
  const worker = (prompt: string) => {
    const command = prompt.split("\n").find((l) => l.startsWith("- done: "))!.slice(8).replace("...", "ok").replace(/^msh /, `"${process.execPath}" "${CLI}" `);
    return spawnSync(command, { shell: true, cwd: "/", encoding: "utf8", env: { ...env(), MSHR_GRAPH: "other" } }).stdout;
  };

  it("finishes more steps than there are slots, and leaves the review to another worker", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1
nodes:
  a: { agent: "do a" }
  b: { agent: "do b" }
  c: { agent: "do c" }
  check-a: { run: "true", needs: [a] }
  review: { agent: "review a", needs: [check-a] }
`);
    msh("plan");
    msh("run");
    until(() => (msh("status").match(/ready {2}/g) ?? []).length >= 3);
    const next = JSON.parse(msh("next", "--all", "--client", "codex", "--limit", "1", "--more", "5", "--json"));
    expect(next.hint).toContain("msh task <id>");
    const b = worker(taskIn(next.tasks[0].dispatch.message));
    expect(b).toContain("a done. Your next step is b.");
    expect(msh("status")).toContain("codex subagent started for a");
    expect(JSON.parse(msh("status", "--json")).nodes.b).toMatchObject({ client: "codex", startedAs: "a" });
    const c = worker(b);
    expect(c).toContain("b done. Your next step is c.");
    until(() => JSON.parse(msh("status", "--json")).nodes.review.status === "ready");
    expect(worker(c)).toContain("c done. There is no other step for you. End your reply now.");
    expect(JSON.parse(msh("wait", "--timeout", "5", "--json")).reason).toBe("agent");
    const [review] = JSON.parse(msh("next", "--all", "--client", "codex", "--json")).tasks;
    expect(review.id).toBe("review");
    expect(worker(taskIn(review.dispatch.message))).toContain("review done. next: msh wait");
    expect(JSON.parse(msh("wait", "--timeout", "5", "--json")).reason).toBe("done");
  });

  it("waits for a command that leads to a step it may take", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { agent: "do a" }\n  slow: { run: "sleep 2" }\n  b: { agent: "do b", needs: [slow] }\n`);
    msh("plan");
    msh("run");
    until(() => JSON.parse(msh("status", "--json")).nodes.a.status === "ready");
    const [a] = JSON.parse(msh("next", "--all", "--client", "codex", "--more", "1", "--json")).tasks;
    expect(worker(taskIn(a.dispatch.message))).toContain("a done. Your next step is b.");
  });

  it("refuses --more where it cannot work", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { agent: "do a" }\n`);
    msh("plan");
    expect(() => msh("next", "--all", "--client", "t3code", "--more", "2")).toThrow(/you wake only when a child ends/);
    expect(() => msh("next", "--all", "--client", "codex", "--more", "x")).toThrow(/non-negative integer/);
    expect(() => msh("next", "a", "--more", "2")).toThrow(/--more requires next --all/);
  });
});
