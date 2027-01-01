import { claimNext, cleanRefPrefix, keptRefPrefix, planRefPrefix, Store, transition } from "@mshr/core";
import { parse as parseYaml } from "yaml";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLIENT_ENV } from "./connectors.js";
import { tempDir } from "./testdir.js";

// 빌드된 CLI로 실제 백그라운드 워커까지 포함한 흐름을 확인한다 (pnpm test가 먼저 빌드한다).
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let dir: string;
const msh = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
const json = (...args: string[]) => JSON.parse(msh(...args, "--json"));

beforeEach(() => {
  dir = tempDir("mshr-cli-");
});
// 백그라운드 워커가 아직 .mshr에 쓰는 중이면 지우다가 ENOTEMPTY가 난다 (macOS): 워커가 끝나길 기다린 뒤 지운다.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
function workerPids(root: string): number[] {
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith("worker.pid"));
  return files.map((f) => Number(JSON.parse(readFileSync(join(root, f), "utf8")).pid)).filter((pid) => pid > 0 && alive(pid));
}
afterEach(() => {
  for (const until = Date.now() + 8_000; Date.now() < until; ) {
    let pids: number[] = [];
    try {
      pids = workerPids(dir);
    } catch {
      // 워커가 잠금 파일을 지우는 중
      continue;
    }
    if (pids.length === 0) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("msh", () => {
  it("prints the package version and the bundled skill", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(msh("--version").trim()).toBe(pkg.version);
    expect(msh("skill")).toMatch(/^---\nname: run-task-graph\n/);
    expect(readFileSync(msh("skill", "--path").trim(), "utf8")).toBe(msh("skill"));
    expect(msh("skill", "inspect")).toMatch(/^---\nname: inspect-task-graph\n/);
    expect(readFileSync(msh("skill", "inspect", "--path").trim(), "utf8")).toBe(msh("skill", "inspect"));
    expect(msh("skill", "clients")).toMatch(/^# mshr: agent nodes/);
    expect(msh("skill", "teams")).toMatch(/^# mshr: teams/);
  });

  it("says what to do when a file or folder it was given is not there, and leaves nothing behind", () => {
    const failed = (...args: string[]) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).not.toMatch(/ENOENT|EISDIR/);
      return r.stderr;
    };
    expect(failed("plan")).toMatch(/^msh: no mshr\.yaml in .*msh plan <file>/);
    expect(failed("plan", "nope.yaml")).toMatch(/cannot read nope\.yaml: it does not exist \(looked in /);
    expect(failed("plan", ".")).toMatch(/it is a directory/);
    expect(failed("patch", "nope.json")).toMatch(/cannot read nope\.json/);
    expect(failed("-C", "nowhere", "status")).toMatch(/cannot use directory .*nowhere: it does not exist/);
    expect(readdirSync(dir)).toEqual([]);

    msh("add", "write", "--agent", "write it");
    msh("run");
    expect(json("wait", "--timeout", "10").reason).toBe("agent");
    const { claim } = json("next").task;
    for (const option of ["--file", "--result-file", "--output"]) {
      expect(failed("done", "write", "--claim", claim, option, "nope.txt")).toMatch(/cannot read nope\.txt/);
    }
    writeFileSync(join(dir, "out.txt"), "the output");
    msh("done", "write", "--claim", claim, "--output", "out.txt");
    expect(json("status").nodes.write.status).toBe("succeeded");
  });

  it("shows in msh status why a headless agent could not run", () => {
    const reason = "Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token.";
    writeFileSync(join(dir, "out.json"), JSON.stringify({ usage: { note: "x".repeat(6000) }, is_error: true, result: reason, type: "result" }));
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, runners: { cli: "cat out.json; exit 1" }, nodes: { a: { agent: "x", runner: "cli" } } }));
    msh("plan");
    expect(spawnSync(process.execPath, [CLI, "run", "--foreground"], { cwd: dir, encoding: "utf8" }).stdout).toContain(`agent error: ${reason}`);
    expect(msh("status")).toContain(`agent error: ${reason}`);
  });

  it("shows in msh status the first line of an agent's report and the last line of a command's output", () => {
    const report = ["**Summary:**", "Fixed the parser.", ...Array.from({ length: 12 }, (_, i) => `- detail ${i}`), "DONE"].join("\n");
    writeFileSync(join(dir, "out.json"), JSON.stringify({ type: "result", result: report }));
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({
      version: 1, runners: { cli: "cat out.json" },
      nodes: { a: { agent: "x", runner: "cli" }, b: { run: "echo building; echo 3 passed" }, c: { run: "true" }, d: { agent: "y" } },
    }));
    msh("plan");
    spawnSync(process.execPath, [CLI, "run", "--foreground"], { cwd: dir, encoding: "utf8" });
    const { claim } = json("next", "d").task;
    msh("done", "d", "--claim", claim, "--summary", "Looks good.\n\n- one nit");
    const status = msh("status");
    expect(status).toMatch(/a +succeeded +Fixed the parser\.$/m);
    expect(status).toMatch(/b +succeeded +3 passed$/m);
    expect(status).toMatch(/c +succeeded +exit 0$/m);
    expect(status).toMatch(/d +succeeded +Looks good\.$/m);
  });

  it("lets a headless agent ask, wait and put its step back with the commands in its prompt", () => {
    // 프롬프트에 적힌 명령을 그대로 셸에서 부르는 가짜 에이전트. 두 번째 시도는 받은 답을 말한다.
    writeFileSync(join(dir, "agent.mjs"), `
      import { execSync } from "node:child_process";
      import { readFileSync } from "node:fs";
      const prompt = readFileSync(process.env.MSHR_PROMPT_FILE, "utf8");
      const line = (start) => prompt.split("\\n").find((l) => l.startsWith(start)).slice(start.length);
      const sh = (cmd) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: "/" });
      const refused = (cmd) => { try { sh(cmd); return "ran"; } catch (e) { return e.stderr.trim(); } };
      if (prompt.includes("Answer from the lead: blue")) console.log("used blue\\nDONE");
      else {
        const heard = sh(line("- ask the lead: ").replace("...", "v1 or v2?"));
        console.log(refused('msh tell lead "no claim"'));
        console.log(refused('msh approve x --ask y --answer z'));
        sh(line("- ask the lead: ").replace("...", "red or blue?").replace("--wait", "--hand-back"));
        console.log(heard.trim() + "\\nDONE");
      }`);
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nrunner: fake\nrunners: { fake: "${process.execPath} agent.mjs" }\nnodes:\n  a: { agent: paint }\n`);
    msh("plan");
    msh("run");
    const first = json("wait", "--timeout", "20");
    expect(first).toMatchObject({ reason: "message", messages: [{ id: "m1", text: "v1 or v2?" }] });
    expect(msh("status")).toMatch(/a +running .*waiting for an answer from the lead/);
    expect(msh("answer", "m1", "v2")).toContain("still running");
    expect(json("wait", "--timeout", "20").messages).toMatchObject([{ id: "m2", text: "red or blue?" }]);
    expect(msh("answer", "m2", "blue")).toContain("can start again");
    expect(json("wait", "--timeout", "20").reason).toBe("done");
    expect(json("status").nodes.a).toMatchObject({ status: "succeeded", summary: "used blue" });
    const prompt = readFileSync(join(dir, ".mshr", "runs", "a", "prompt.md"), "utf8");
    for (const text of ["(m1):\nv2", "needs --claim <token>", "only the lead records"]) expect(prompt).toContain(text);
  }, 30_000);

  it("does not leave a worker waiting for an answer that another one only promised", () => {
    writeFileSync(join(dir, "mshr.yaml"), "version: 1\nnodes:\n  a: { agent: A }\n  b: { agent: B }\n");
    msh("plan");
    msh("run", "--foreground");
    const [a, b] = json("next", "--all", "--client", "codex").tasks.map((t: { claim: string }) => ["--claim", t.claim]) as [string[], string[]];
    msh("ask", "user", "blue or red?", ...a);
    msh("ask", "a", "which color?", ...b);
    expect(msh("inbox", ...a)).toMatch(/if you cannot answer yet.*answer m2 "\.\.\." --later --claim/);
    expect(() => msh("answer", "m2", "x", "--later")).toThrow(/for a worker/);
    // 약속을 답으로 보낸 경우: 물어본 쪽은 더 올 것이 없음을, 약속한 쪽은 알릴 것이 남았음을 듣는다.
    msh("answer", "m2", "I will tell you", ...a);
    expect(msh("inbox", "--wait", ...b)).toMatch(/nothing more comes by itself.*ask a "\.\.\."/);
    expect(msh("inbox", "--wait", ...b)).toContain("there is nothing to wait for");
    msh("ask", "a", "and now?", ...b);
    msh("answer", "m3", "when the user picks", "--later", ...a);
    expect(msh("inbox", "--wait", ...b)).toContain("a cannot answer your question");
    msh("answer", "m1", "blue");
    expect(msh("inbox", "--wait", ...a)).toMatch(/b does not: .*tell b [^]*you said you would answer later: when the user picks/);
    expect(() => msh("done", "a", "--summary", "ok", ...a)).toThrow();
    msh("done", "a", "--summary", "ok", ...a);
    expect(msh("status")).toContain("it had said it would answer later: when the user picks");
    expect(msh("inbox", ...b)).toMatch(/m3 \(asked lead\)[^]*no other step is being worked on now/);
  }, 30_000);

  it("asks the user through an approval node and records the answer", () => {
    msh("add", "ok", "--approve", "Merge PR 12?");
    msh("add", "merge", "--run", "echo merged", "--needs", "ok");
    msh("run");
    const waited = json("wait", "--timeout", "20");
    expect(waited).toMatchObject({ reason: "approval", approvals: [{ id: "ok", question: "Merge PR 12?" }] });
    const { ask } = waited.approvals[0];
    const text = msh("wait", "--timeout", "0");
    expect(text).toContain("waiting for the user (ok): Merge PR 12?");
    expect(text).toContain(`msh approve ok --ask ${ask} --answer "..."`);
    expect(() => msh("done", "ok", "--takeover", "--plan", waited.planId)).toThrow(/is an approval/);
    expect(() => msh("approve", "ok", "--ask", ask)).toThrow(/usage/);
    expect(() => execFileSync(process.execPath, [CLI, "approve", "ok", "--ask", ask, "--answer", "yes"], { cwd: dir, encoding: "utf8", env: { ...process.env, MSHR_MEMBER: "a" } })).toThrow(/only the lead/);
    msh("approve", "ok", "--ask", ask, "--answer", "yes, go ahead");
    expect(json("wait", "--timeout", "20")).toMatchObject({ reason: "done", nodes: { ok: { status: "succeeded", summary: "yes, go ahead" } } });
  });

  it("asks the user to pick one of the options and goes on with that branch", () => {
    msh("add", "look", "--approve", "Which layout?", "--option", "sidebar", "--option", "tabs", "--recommend", "2");
    writeFileSync(join(dir, "ops.json"), JSON.stringify(["sidebar", "tabs"].map((id) => ({ op: "add", id, node: { run: `echo ${id}`, needs: ["look"], when: { from: "look", equals: id } } }))));
    msh("patch", "ops.json");
    msh("run");
    const { ask } = json("wait", "--timeout", "20").approvals[0];
    expect(msh("status")).toMatch(/option "sidebar"\n  option "tabs" \(recommended\)\n  ask the user to pick one/);
    expect(() => msh("approve", "look", "--ask", ask, "--answer", "tabs please")).toThrow(/needs a choice: "sidebar", "tabs"/);
    expect(() => msh("reject", "look", "--ask", ask, "--option", "tabs", "--reason", "no")).toThrow(/goes with msh approve/);
    msh("approve", "look", "--ask", ask, "--option", "tabs", "--answer", "tabs please");
    expect(json("wait", "--timeout", "20")).toMatchObject({ reason: "done", nodes: { look: { status: "succeeded" }, sidebar: { status: "skipped" }, tabs: { status: "succeeded" } } });
    expect(() => msh("add", "x", "--approve", "?", "--option", "a", "--recommend", "2")).toThrow(/number of one of/);
  });

  it("writes a run map, explains cache decisions, and shows the budget", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nbudget: { agentRuns: 5 }\nnodes:\n  a: { run: "echo a", inputs: [] }\n`);
    msh("plan");
    msh("run", "--foreground");
    msh("map", "--out", "map.html");
    const html = readFileSync(join(dir, "map.html"), "utf8");
    expect(html).toMatch(/<title>mshr map<\/title>/);
    expect(html).toContain('"id":"a"');
    expect(msh("why", "a")).toMatch(/first run/);
    expect(json("budget")).toMatchObject({ budget: { agentRuns: 5 }, spent: { runs: 0 }, reached: null });
    expect(json("budget", "--runs", "9").budget).toEqual({ agentRuns: 9 });
  });

  it("runs the plan, run, wait, next, done loop", () => {
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
nodes:
  build: { run: "echo built" }
  review: { agent: "look at the build", needs: [build] }
  ship: { run: "echo shipped", needs: [review] }
`,
    );
    msh("plan");
    msh("run");
    expect(json("wait", "--timeout", "10").reason).toBe("agent");
    const { task } = json("next");
    expect(task.id).toBe("review");
    expect(task.upstream[0].summary).toContain("built");
    // 안내한 마무리 명령에 받은 배정의 token이 들어 있고, token 없는 done은 거절된다
    expect(task.claim).toMatch(/^[0-9a-f-]{36}$/);
    // token은 배정을 쥔 쪽(여기선 리드)에게만 보이고, 아닌 쪽에게 --takeover를 기본으로 내밀지 않는다
    expect(msh("task", "review")).toContain(`msh done review --claim ${task.claim}`);
    const other = msh("task", "review", "--as", "someone");
    expect(other).not.toContain(task.claim);
    expect(other).toMatch(/you do not hold it/);
    expect(other).not.toMatch(/when finished:/);
    // 멤버 터미널(MSHR_MEMBER)에서는 --as 없이도 그 멤버로 본다: 리드가 쥔 배정의 token이 보이지 않는다
    const inMember = execFileSync(process.execPath, [CLI, "task", "review"], { cwd: dir, encoding: "utf8", env: { ...process.env, MSHR_MEMBER: "someone" } });
    expect(inMember).not.toContain(task.claim);
    // 지난 배정이면 파일을 읽기 전에 거절한다 (없는 파일이어도 ENOENT가 아니라 배정 안내)
    expect(() => msh("done", "review", "--claim", "stale", "--file", "missing.md")).toThrow(/no longer assigned to you/);
    expect(() => msh("done", "review", "--summary", "fine")).toThrow(/needs the claim token.*--takeover/s);
    expect(() => msh("done", "review", "--claim", "not-mine", "--summary", "fine")).toThrow(/no longer assigned to you/);
    msh("done", "review", "--claim", task.claim, "--summary", "fine");
    const done = json("wait", "--timeout", "10");
    expect(done.reason).toBe("done");
    expect(done.nodes.ship.status).toBe("succeeded");
  });

  it("does not wake for an optional node that fails, and counts the run as done", () => {
    writeFileSync(join(dir, "mshr.yaml"), "version: 1\nnodes:\n  probe: { run: 'exit 1', optional: true }\n  next: { run: 'sleep 0.3', needs: [probe] }\n");
    msh("plan");
    msh("run");
    expect(json("wait", "--timeout", "10").reason).toBe("done");
  });

  it("reports a failure that happened before wait was called", () => {
    msh("add", "bad", "--run", "exit 2");
    msh("add", "slow", "--run", "sleep 1");
    msh("run");
    execFileSync("sleep", ["0.5"]);
    expect(json("wait", "--timeout", "10").reason).toBe("failed");
    expect(json("wait", "--timeout", "10").reason).toBe("idle");
  });

  it("rejects invalid edits without changing the graph", () => {
    msh("add", "a", "--run", "echo a");
    expect(() => msh("dep", "a", "--needs", "a")).toThrow();
    expect(json("status").nodes).toEqual({ a: { status: "pending" } });
  });
  it("takes long text from --file and lists open role work in msh org", () => {
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
teams:
  core: { owns: ["src/core.js"] }
nodes:
  impl: { agent: "write it", team: core, role: backend, review: frontend }
`,
    );
    msh("plan");
    writeFileSync(join(dir, "note.txt"), 'handlers -> { status, body }\nerrors: "HttpError"\n');
    msh("note", "--role", "backend", "--file", "note.txt");
    expect(msh("notes", "--role", "backend")).toContain('handlers -> { status, body }\n  errors: "HttpError"');
    expect(msh("org")).toContain("role work (any team): impl-review (frontend)");
    expect(msh("org")).not.toContain("lead (unassigned)");
  });
  it("runs members in their own worktrees and applies their work on done", () => {
    const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
    run("git", "init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".mshr\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "fake-term.mjs"), `import { writeFileSync } from "node:fs";
export default { name: "fake", spawn(o) { writeFileSync("unset.json", JSON.stringify(o.unsetEnv)); return o.name; }, send() {}, read: () => "", alive: () => true, close() {}, attachHint: () => "" };\n`);
    run("git", "add", "-A");
    run("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
teams:
  t: { owns: ["a.txt"] }
  u: { owns: ["b.txt"] }
org: { isolation: worktree }
nodes:
  edit: { agent: "append two to a.txt", team: t, role: dev }
  check: { run: "grep -q two a.txt", needs: [edit], inputs: ["a.txt"] }
`,
    );
    const env = { ...process.env, MSHR_WORKTREES: join(dir, ".wt") };
    const m = (cwd: string, ...args: string[]) =>
      execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...env, MSHR_ROOT: dir } });
    m(dir, "plan");
    m(dir, "members", "up", "--team", "t", "--role", "dev", "--agent", "true", "--term", "./fake-term.mjs");
    expect(JSON.parse(readFileSync(join(dir, "unset.json"), "utf8"))).toEqual(CLIENT_ENV);
    const member = JSON.parse(m(dir, "members", "--json")).members;
    const session = member["t-dev-1"].session as string;
    // 띄운 터미널처럼: 이름과 세션 id를 환경으로 받는다. 세션 id 없이 같은 이름으로 부르면 거절된다.
    expect(() => execFileSync(process.execPath, [CLI, "work", "--as", "t-dev-1", "--timeout", "1"], { cwd: dir, encoding: "utf8", stdio: "pipe", env: { ...env, MSHR_ROOT: dir } })).toThrow(
      /already registered by another session/,
    );
    const inTerm = (...args: string[]) =>
      execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: { ...env, MSHR_ROOT: dir, MSHR_MEMBER: "t-dev-1", MSHR_SESSION: session } });
    const task = JSON.parse(inTerm("work", "--as", "t-dev-1", "--timeout", "5", "--json")).task;
    expect(task.id).toBe("edit");
    const wt = task.workspace as string;
    expect(wt).toContain(join(dir, ".wt"));
    expect(wt).toContain(session);
    writeFileSync(join(wt, "a.txt"), "one\ntwo\n");
    writeFileSync(join(wt, "b.txt"), "not my team\n");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n"); // 본 트리는 아직 그대로
    m(wt, "done", "edit", "--claim", task.claim, "--summary", "added two");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("not my team\n");
    expect(m(dir, "org")).toContain("b.txt [u]");
    expect(run("git", "log", "--oneline").trim().split("\n")).toHaveLength(1);
    m(dir, "members", "down");
    expect(existsSync(wt)).toBe(false);
    expect(run("git", "worktree", "list").trim().split("\n")).toHaveLength(1);
  });
  it("starts codex members without login shells, which would put the user's own msh first", () => {
    const bin = join(dir, "fakebin");
    mkdirSync(bin);
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, "argv.txt")}"\n`, { mode: 0o755 });
    // 받은 명령을 그대로 셸에서 돌리는 터미널
    writeFileSync(join(dir, "fake-term.mjs"), `import { execFileSync } from "node:child_process";
export default { name: "fake", spawn(o) { execFileSync("sh", ["-c", o.command], { env: { ...process.env, ...o.env } }); return o.name; }, send() {}, read: () => "", alive: () => true, close() {}, attachHint: () => "" };\n`);
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nteams: { t: {} }\nnodes:\n  edit: { agent: "edit", team: t, role: dev }\n`);
    const env = { ...process.env, MSHR_ROOT: dir, PATH: `${bin}:${process.env.PATH}` };
    const m = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env });
    m("plan");
    m("members", "up", "--team", "t", "--role", "dev", "--agent", "codex", "--term", "./fake-term.mjs");
    const argv = readFileSync(join(dir, "argv.txt"), "utf8");
    expect(argv).toMatch(/^-c\nallow_login_shell=false\n./);
    expect(argv).toContain("t-dev-1");
  });
  it("runs headless agent nodes in their own worktrees and applies the result", () => {
    const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
    run("git", "init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".mshr\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    run("git", "add", "-A");
    run("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
runners:
  fake: 'pwd > where.txt && echo two >> a.txt && echo DONE'
runner: fake
org: { isolation: worktree }
nodes:
  edit: { agent: "append two" }
  check: { run: "grep -q two a.txt", needs: [edit], inputs: ["a.txt"] }
`,
    );
    const env = { ...process.env, MSHR_WORKTREES: join(dir, ".wt") };
    const m = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env });
    m("plan");
    m("run", "--foreground");
    expect(m("status")).toContain("2 succeeded");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(join(dir, "where.txt"), "utf8")).toContain(join(dir, ".wt"));
    expect(existsSync(join(dir, ".wt"))).toBe(true);
    expect(run("git", "worktree", "list").trim().split("\n")).toHaveLength(1);
  });
  it("records a failed apply and keeps the workspace of a successful runner", () => {
    const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
    run("git", "init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".mshr\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    run("git", "add", "-A");
    run("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    writeFileSync(join(dir, "mshr.yaml"), `version: 1
runners:
  fake: 'echo two >> a.txt && touch "$(git rev-parse --git-path index.lock)" && echo DONE'
runner: fake
org: { isolation: worktree }
nodes:
  edit: { agent: "append two" }
`);
    const env = { ...process.env, MSHR_WORKTREES: join(dir, ".wt") };
    const m = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env });
    m("plan");
    m("run", "--foreground");
    expect(m("status")).toContain("1 failed");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n");
    const { kept } = JSON.parse(m("worktrees", "--json"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(kept[0].path, "a.txt"), "utf8")).toBe("one\ntwo\n");
    const lock = run("git", "-C", kept[0].path, "rev-parse", "--git-path", "index.lock").trim();
    rmSync(lock);
    m("worktrees", "clean");
    expect(existsSync(kept[0].path)).toBe(false);
  });
  it("gc previews, prunes stale state and orphaned refs, and keeps refs/mshr/kept unless --kept", () => {
    const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" }).trim();
    run("git", "init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".mshr\nstate\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    run("git", "add", "-A");
    run("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    const head = run("git", "rev-parse", "HEAD");
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { run: "echo a", inputs: [] }\n  b: { agent: "review" }\n`);
    writeFileSync(join(dir, "side.yaml"), `version: 1\nnodes:\n  b: { run: "echo b", inputs: [] }\n`);
    msh("plan");
    msh("run", "--foreground");
    msh("-g", "side", "plan", "side.yaml");
    writeFileSync(join(dir, ".mshr", "cache", "stale.json"), "{}");
    mkdirSync(join(dir, ".mshr", "runs", "gone"), { recursive: true });
    mkdirSync(join(dir, ".mshr", "tmp"), { recursive: true });
    writeFileSync(join(dir, ".mshr", "tmp", "handoff.md"), "member summary\n");

    const cleanP = cleanRefPrefix(dir);
    const planP = planRefPrefix(dir);
    const keptP = keptRefPrefix(dir);
    const defaultStore = new Store(dir, null);
    const claimToken = claimNext(defaultStore, { only: "b" })!.claim!;
    const defaultPlanRef = `${planP}/${claimToken}/${head}`;
    transition(defaultStore, { type: "stage", id: "b", token: claimToken, to: head, plan: { paths: ["a.txt"], before: head, after: head, ref: defaultPlanRef } });
    run("git", "update-ref", `${defaultPlanRef}/before`, head);
    run("git", "update-ref", `${defaultPlanRef}/after`, head);
    run("git", "update-ref", `${cleanP}/dead`, head);
    run("git", "update-ref", `${keptP}/dead/${head}`, head);
    const refs = () => run("git", "for-each-ref", "--format=%(refname)", "refs/mshr").split("\n").filter(Boolean);

    // -g side로 실행해도 기본 그래프의 staged plan ref는 살아 있다
    expect(json("-g", "side", "gc", "--dry-run")).toMatchObject({ planRefsRemoved: [], cleanRefsRemoved: [`${cleanP}/dead`] });

    // --dry-run은 잠금 회수와 projects/sessions 기록을 전혀 남기지 않고, --days와 -C를 안내에 이어 준다
    const stateDir = join(dir, "state");
    const staleLock = join(dir, ".mshr", "graph.lock");
    mkdirSync(staleLock, { recursive: true });
    const dryEnv = { ...process.env, MSHR_STATE_DIR: stateDir, MSHR_SESSION: "gc-dry-sess" };
    const dry = spawnSync(process.execPath, [CLI, "-C", dir, "gc", "--dry-run", "--days", "30"], { cwd: dir, env: dryEnv, encoding: "utf8" });
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("would remove:");
    expect(dry.stdout).toContain(`msh -C ${dir} -g main gc --days 30 without --dry-run`);
    expect(dry.stdout).toContain(`git -C ${dir} for-each-ref ${keptP}`);
    expect(dry.stdout).toContain(`msh -C ${dir} -g main gc --days 30 --kept`);
    expect(existsSync(staleLock)).toBe(true);
    expect(existsSync(stateDir)).toBe(false);
    rmSync(staleLock, { recursive: true, force: true });

    // MSHR_GRAPH=side 환경에서 -g main을 주면 안내 명령도 -g main을 유지한다
    const pinned = spawnSync(process.execPath, [CLI, "-g", "main", "gc", "--dry-run", "--days", "0"], {
      cwd: dir,
      env: { ...process.env, MSHR_GRAPH: "side" },
      encoding: "utf8",
    });
    expect(pinned.status).toBe(0);
    expect(pinned.stdout).toContain("msh -g main gc --days 0 without --dry-run");
    expect(pinned.stdout).toContain(`git for-each-ref ${keptP}`);
    expect(pinned.stdout).toContain("msh -g main gc --days 0 --kept");

    // MSHR_GRAPH=main만 물려받아도 안내 명령에 -g main을 유지한다
    const inheritedMain = spawnSync(process.execPath, [CLI, "gc", "--dry-run"], {
      cwd: dir,
      env: { ...process.env, MSHR_GRAPH: "main" },
      encoding: "utf8",
    });
    expect(inheritedMain.status).toBe(0);
    expect(inheritedMain.stdout).toContain("run msh -g main gc without --dry-run");
    expect(inheritedMain.stdout).toContain("msh -g main gc --kept");

    const preview = json("gc", "--dry-run");
    expect(preview).toMatchObject({ dryRun: true, cacheRemoved: [], runDirsRemoved: ["gone"], cleanRefsRemoved: [`${cleanP}/dead`], keptRefs: [`${keptP}/dead/${head}`], keptRefsRemoved: [], worktreePruned: false });
    const text = msh("gc", "--dry-run");
    expect(text).toContain("msh gc --kept");
    expect(refs()).toHaveLength(4);

    const r = json("gc", "--days", "0");
    expect(r).toMatchObject({ dryRun: false, cacheRemoved: ["stale"], runDirsRemoved: ["gone"], cleanRefsRemoved: [`${cleanP}/dead`], planRefsRemoved: [], keptRefsRemoved: [], worktreePruned: true });
    expect(existsSync(join(dir, ".mshr", "cache", "stale.json"))).toBe(false);
    expect(existsSync(join(dir, ".mshr", "tmp", "handoff.md"))).toBe(true);
    expect(refs()).toEqual([`${keptP}/dead/${head}`, `${defaultPlanRef}/after`, `${defaultPlanRef}/before`].sort());
    expect(msh("status")).toContain("a ");

    const kept = msh("gc", "--kept");
    expect(kept).toContain("removed:");
    expect(kept).toContain("1 refs/mshr/kept ref");
    expect(refs()).toEqual([`${defaultPlanRef}/after`, `${defaultPlanRef}/before`].sort());
    expect(msh("gc")).toContain("nothing to clean");

    for (const bad of [["--days=-1"], ["--days=abc"], ["--days", "-1"]]) {
      const out = spawnSync(process.execPath, [CLI, "gc", ...bad], { cwd: dir, encoding: "utf8" });
      expect(out.status).toBe(2);
    }
  });
  it("rejects non-single-segment graph names with exit code 2", () => {
    for (const badGraph of ["feature/ui", "../escape", "a\\b", "..", "bad\u0085name"]) {
      const out = spawnSync(process.execPath, [CLI, "-g", badGraph, "init"], { cwd: dir, encoding: "utf8" });
      expect(out.status).toBe(2);
      expect(out.stderr).toMatch(/invalid graph name/i);
    }
    expect(existsSync(join(dir, ".mshr", "graphs", "feature"))).toBe(false);
    expect(existsSync(join(dir, ".mshr", "escape"))).toBe(false);
    expect(existsSync(join(dir, ".mshr", "graphs", "bad\u0085name"))).toBe(false);

    const badEnv = spawnSync(process.execPath, [CLI, "gc"], { cwd: dir, env: { ...process.env, MSHR_GRAPH: "feature/ui" }, encoding: "utf8" });
    expect(badEnv.status).toBe(2);
    expect(badEnv.stderr).toMatch(/invalid graph name/i);

    const badConnect = spawnSync(process.execPath, [CLI, "connect", "t3code", "--workflow"], {
      cwd: dir,
      env: { ...process.env, MSHR_GRAPH: "feature/ui" },
      encoding: "utf8",
    });
    expect(badConnect.status).toBe(2);
    expect(badConnect.stderr).toMatch(/invalid graph name/i);
    expect(existsSync(join(dir, ".t3"))).toBe(false);
  });
  it("keeps a second graph side by side under a name instead of replacing the first", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  a: { run: "echo a" }\n`);
    writeFileSync(join(dir, "other.yaml"), `version: 1\nnodes:\n  b: { run: "echo b" }\n`);
    msh("plan");
    expect(() => msh("plan", "other.yaml")).toThrow(/msh plan other.yaml -g other/);
    msh("plan", "other.yaml", "-g", "other");
    msh("-g", "other", "run", "--foreground");
    expect(msh("-g", "other", "status")).toContain("b ");
    expect(msh("status")).toContain("a ");
    expect(msh("status")).not.toContain("b ");
    msh("plan", "other.yaml", "--replace");
    expect(msh("status")).toContain("b ");
  });
  it("does not wake wait for the same failure again, exports edits, and adds -g to hints", () => {
    writeFileSync(join(dir, "g.yaml"), `version: 1\nnodes:\n  bad: { run: "echo broken; exit 1" }\n  ok: { run: "echo fine" }\n`);
    msh("plan", "g.yaml", "-g", "g");
    msh("-g", "g", "run", "--foreground");
    expect(json("-g", "g", "wait", "--timeout", "1").reason).toBe("failed");
    msh("-g", "g", "run", "--foreground"); // 같은 실패가 또 난다
    expect(json("-g", "g", "wait", "--timeout", "1").reason).not.toBe("failed");
    const added = msh("-g", "g", "add", "extra", "--run", "echo x", "--needs", "ok");
    expect(added).toContain("msh -g g export g.yaml");
    msh("-g", "g", "export", "g.yaml");
    expect(readFileSync(join(dir, "g.yaml"), "utf8")).toContain("extra:");
    expect(msh("-g", "g", "wait", "--timeout", "1")).not.toMatch(/\bmsh (?!-g)[a-z]/);
    // 마무리·인계 안내도 같은 그래프를 가리킨다 (기본 그래프의 같은 이름 노드를 끝내지 않게).
    expect(msh("-g", "g", "why", "ok")).toContain("msh -g g run");
    expect(() => msh("-g", "g", "plan", "msh work.yaml")).toThrow(/msh work\.yaml/);
    const instruction = "Verify that help prints msh work";
    msh("-g", "g", "add", "rev", "--agent", instruction);
    msh("-g", "g", "run", "--foreground");
    expect(msh("-g", "g", "task", "rev")).toContain('msh -g g done rev --takeover');
    expect(msh("-g", "g", "task", "rev")).toContain(instruction);
    const next = json("-g", "g", "next", "rev");
    expect(next.commands.done).toMatch(/^msh -g g done rev --claim /);
  });
  it("puts who handles each agent node in status --json", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  mine: { agent: "x" }\n  qa: { agent: "y", role: qa }\n`);
    msh("plan");
    msh("run", "--foreground");
    const nodes = json("status").nodes;
    expect(nodes.mine).toMatchObject({ status: "ready", route: { kind: "lead" }, owner: "lead agent" });
    expect(nodes.qa).toMatchObject({ status: "ready", route: { kind: "role", role: "qa" }, owner: "role qa" });
    expect(msh("status")).toMatch(/qa .*role qa: y/);
  });
  it("shows titles next to ids in the terminal", () => {
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
nodes:
  fix-a: { title: 빈 값 파싱 고치기, agent: "long instruction" }
  check: { title: Check output, run: "echo broken; exit 1" }
  ok: { title: Say hi, run: "echo hi" }
  later: { title: Ship it, run: "true", needs: [fix-a] }
  plain: { agent: "no title here" }
`,
    );
    msh("plan");
    msh("run", "--foreground");
    const status = msh("status");
    expect(status).toMatch(/^\? fix-a +ready +빈 값 파싱 고치기 · lead agent$/m);
    expect(status).toMatch(/^✗ check +failed +Check output · exit 1/m);
    expect(status).toMatch(/^✓ ok +succeeded +Say hi · hi$/m);
    expect(status).toMatch(/^ {2}later +pending +Ship it$/m);
    expect(status).toMatch(/^\? plain +ready +lead agent: no title here$/m);
    expect(status).not.toContain("long instruction");
    expect(json("status").nodes["fix-a"].title).toBe("빈 값 파싱 고치기");
    expect(json("status").nodes.plain).not.toHaveProperty("title");
    expect(msh("resume")).toMatch(/^fix-a {2}ready · 빈 값 파싱 고치기 · lead agent/m);
    expect(msh("show", "fix-a")).toContain("title: 빈 값 파싱 고치기");
    const { task } = json("next", "fix-a", "--client", "claude-code");
    expect(task.dispatch.description).toBe("msh fix-a: 빈 값 파싱 고치기");
    expect(msh("status")).toMatch(/fix-a +claimed +빈 값 파싱 고치기 · claude-code subagent/);
    expect(msh("task", "fix-a")).toMatch(/title: 빈 값 파싱 고치기\n[^]*instruction: long instruction/);
  });
  it("says when an edit releases a claimed node, and names a missing named graph", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  src: { run: "echo v1" }\n  rev: { agent: "review", needs: [src] }\n`);
    msh("plan");
    msh("run", "--foreground");
    expect(json("next").task.id).toBe("rev");
    expect(msh("rerun", "src")).toMatch(/claims released: rev\. Work on rev may still be going on/);
    const env = { ...process.env, MSHR_GRAPH: "nope" };
    expect(() => execFileSync(process.execPath, [CLI, "status"], { cwd: dir, encoding: "utf8", env, stdio: "pipe" })).toThrow(
      /named graph "nope" \(from MSHR_GRAPH\) not found/,
    );
  });
  it("lets -C name the project over an inherited MSHR_ROOT/MSHR_GRAPH", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  here: { run: "echo" }\n`);
    msh("plan");
    const other = tempDir("mshr-other-");
    try {
      writeFileSync(join(other, "mshr.yaml"), `version: 1\nnodes:\n  there: { run: "echo" }\n`);
      execFileSync(process.execPath, [CLI, "plan"], { cwd: other });
      const env = { ...process.env, MSHR_ROOT: other, MSHR_GRAPH: "nope" };
      const st = (args: string[]) => JSON.parse(execFileSync(process.execPath, [CLI, ...args, "status", "--json"], { cwd: "/", encoding: "utf8", env }));
      expect(Object.keys(st(["-C", dir]).nodes)).toEqual(["here"]);
      expect(Object.keys(st(["-C", dir, "-g", "main"]).nodes)).toEqual(["here"]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
  it("merges a team into another, keeping work in progress, and refuses to remove a team with members", () => {
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
teams:
  users: { owns: ["src/users/**"] }
  todos: { owns: ["src/todos/**"] }
nodes:
  u1: { agent: "users api", team: users, role: backend }
  u2: { agent: "users ui", team: users, role: frontend }
  t1: { agent: "todos api", team: todos, role: backend }
`,
    );
    msh("plan");
    msh("run", "--foreground");
    // msh가 띄우지 않은 멤버: 처음 msh work가 새 세션을 등록하고, 다음 호출에 넘길 --session을 알려 준다.
    const mpath = join(dir, ".mshr", "members.json");
    const first = JSON.parse(msh("work", "--as", "u-be", "--team", "users", "--role", "backend", "--timeout", "5", "--json"));
    const u1 = first.task;
    expect(msh("work", "--as", "u-be", "--session", first.session, "--timeout", "1")).toContain(`--session ${first.session}`);
    expect(u1.id).toBe("u1");
    expect(() => msh("team", "rm", "users")).toThrow(/still has members: u-be/);
    const r = json("team", "merge", "users", "--into", "todos");
    expect(r).toMatchObject({ ok: true, nodes: 2, members: ["u-be"] });
    const status = json("status");
    expect(JSON.stringify(status)).toContain("u1");
    const graph = msh("export");
    expect(graph).toContain("src/users/**");
    expect(graph).not.toMatch(/^ {2}users:/m);
    expect(graph).toMatch(/u1:\n\s+agent: users api\n\s+team: todos\n\s+role: backend/);
    expect(JSON.parse(readFileSync(mpath, "utf8"))["u-be"].team).toBe("todos");
    // 진행 중이던 u1은 claim이 그대로고, 옮겨 간 멤버가 끝낼 수 있다.
    expect(msh("show", "u1")).toMatch(/claimed/);
    msh("done", "u1", "--claim", u1.claim, "--summary", "ok");
    expect(msh("show", "u1")).toMatch(/succeeded/);
    // 이제 멤버가 없는 팀은 지울 수 있다.
    msh("team", "add", "spare");
    msh("team", "rm", "spare");
  });
  it("returns promptly when the only open work is the member's own question", () => {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, teams: { t1: {}, t2: {} }, nodes: { setup: { run: "true" } } }));
    msh("plan");
    msh("run", "--foreground");
    msh("ask", "--role", "be", "error format?", "--as", "m1");
    const answer = execFileSync(process.execPath, [CLI, "work", "--as", "m1", "--team", "t1", "--role", "be", "--timeout", "10"], {
      cwd: dir, encoding: "utf8", timeout: 5_000,
    });
    expect(answer).toContain("nothing left for you in team t1");
    expect(json("work", "--as", "m2", "--team", "t2", "--role", "be", "--timeout", "1").task.id).toBe("ask-1");
  });

  it("gives questions asked at the same moment their own ids", async () => {
    writeFileSync(join(dir, "mshr.yaml"), "version: 1\nnodes:\n  a: { run: \"true\", inputs: [] }\n");
    msh("plan");
    const { spawn } = await import("node:child_process");
    const ask = (i: number) =>
      new Promise<void>((done) => spawn(process.execPath, [CLI, "ask", "--role", "be", `q${i}`, "--as", `m${i}`], { cwd: dir }).on("exit", () => done()));
    await Promise.all([1, 2, 3, 4, 5, 6].map(ask));
    const graph = msh("export");
    for (const i of [1, 2, 3, 4, 5, 6]) expect(graph).toContain(`ask-${i}:`);
    for (const i of [1, 2, 3, 4, 5, 6]) expect(graph).toContain(`askedBy: m${i}`);
  });
});

it("keeps exactly one of two concurrent plans from different files", async () => {
  const attempts = ["a", "b"].map((id) => {
    writeFileSync(join(dir, id + ".yaml"), JSON.stringify({ version: 1, nodes: { [id]: { run: "pwd" } } }));
    return new Promise<{ id: string; ok: boolean; stderr: string }>((resolve) => {
      execFile(process.execPath, [CLI, "plan", id + ".yaml"], { cwd: dir }, (error, _, stderr) => {
        resolve({ id, ok: !error, stderr });
      });
    });
  });
  const results = await Promise.all(attempts);
  const winners = results.filter((r) => r.ok);
  expect(winners).toHaveLength(1);
  expect(results.find((r) => !r.ok)?.stderr).toContain("--replace");
  const events = readFileSync(join(dir, ".mshr", "events.jsonl"), "utf8").trim().split("\n");
  expect(events).toHaveLength(1);
  expect(JSON.parse(events[0]!).source).toBe(winners[0]!.id + ".yaml");
});

it("reports the first failure again after replanning the same node", () => {
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { check: { run: "exit 1" } } }));
  for (let i = 0; i < 2; i++) {
    msh("plan");
    msh("run", "--foreground");
    expect(json("wait", "--timeout", "5").reason).toBe("failed");
    expect(json("map").nodes[0].status).toBe("failed");
  }
});

it("requires the reviewed plan ID for takeover even when the command starts after replacement", () => {
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { x: { agent: "review" } } }));
  msh("plan");
  msh("run", "--foreground");
  const old = json("task", "x").task.planId;
  msh("plan");
  msh("run", "--foreground");
  const id = json("task", "x").task.planId;
  expect(id).not.toBe(old);
  expect(msh("task", "x")).toContain("--takeover --plan " + id);
  for (const verb of ["done", "fail"]) {
    expect(() => msh(verb, "x", "--takeover")).toThrow(/requires --plan/);
    expect(() => msh(verb, "x", "--takeover", "--plan", old, "--file", "missing")).toThrow(/plan was replaced/);
  }
  expect(() => msh("__worker", "abc")).toThrow(/valid plan ID/);
  expect(json("status").nodes.x.status).toBe("ready");
  msh("done", "x", "--takeover", "--plan", id, "--summary", "current");
  expect(json("status").nodes.x.summary).toBe("current");
});

it("opens the web to an agent node with msh add --web, and limits how long its result is used", () => {
  msh("add", "look", "--agent", "look it up", "--web", "--max-age", "1d");
  msh("add", "think", "--agent", "think");
  expect(JSON.parse(readFileSync(join(dir, ".mshr", "graph.json"), "utf8")).nodes).toEqual({ look: { agent: "look it up", web: true, maxAge: "1d" }, think: { agent: "think" } });
});

it("merges concurrent budget edits across a run and refreshes graph.json", async () => {
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { x: { agent: "review" } } }));
  msh("plan");
  const commands = [["budget", "--usd", "7"], ["run", "--foreground"], ["budget", "--runs", "3"]];
  await Promise.all(commands.map(args => new Promise<void>((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { cwd: dir }, err => err ? reject(err) : resolve());
  })));
  const expected = { usd: 7, agentRuns: 3 };
  expect(json("budget").budget).toEqual(expected);
  expect(JSON.parse(readFileSync(join(dir, ".mshr", "graph.json"), "utf8")).budget).toEqual(expected);
});

it("reports committed edits even when the graph snapshot cannot be refreshed", () => {
  msh("add", "a", "--run", "pwd");
  const path = join(dir, ".mshr", "graph.json");
  rmSync(path);
  mkdirSync(path);
  const edit = spawnSync(process.execPath, [CLI, "add", "b", "--run", "pwd", "--json"], { cwd: dir, encoding: "utf8" });
  expect(edit.status).toBe(0);
  expect(JSON.parse(edit.stdout).ok).toBe(true);
  expect(edit.stderr).toContain("MSHR_SNAPSHOT");
  expect(json("status").nodes.b.status).toBe("pending");
  rmSync(path, { recursive: true });
  msh("add", "c", "--run", "pwd");
  expect(Object.keys(JSON.parse(readFileSync(path, "utf8")).nodes)).toEqual(["a", "b", "c"]);
});

it("warns once on wait and after completion without losing the result or mixing graphs", () => {
  const call = (...args: string[]) => spawnSync(process.execPath, [CLI, "-g", "g", ...args, "--json"], { cwd: dir, encoding: "utf8" });
  msh("-g", "g", "add", "x", "--agent", "review");
  msh("-g", "g", "run", "--foreground");
  const { task } = json("-g", "g", "next");
  const file = join(dir, ".mshr", "graphs", "g", "worker.pid");
  writeFileSync(file, JSON.stringify({ host: "other-host", id: "old", pid: process.pid, started: "old" }));
  const wait = call("wait", "--timeout", "0.5");
  expect(wait.status).toBe(0);
  expect(JSON.parse(wait.stdout)).toMatchObject({ reason: "timeout", workerWarnings: [expect.stringMatching(/msh -C .* -g g unlock/)] });
  expect(wait.stderr.match(/another host/g)).toHaveLength(1);
  const done = call("done", "x", "--claim", task.claim);
  expect(done.status).toBe(0);
  expect(JSON.parse(done.stdout).workerWarnings[0]).toContain("worker not started");
  expect(json("-g", "g", "status").nodes.x.status).toBe("succeeded");
  writeFileSync(file, "{");
  expect(call("unlock").stderr).toMatch(/msh -C .* -g g unlock --corrupt-worker/);
  expect(call("unlock", "--corrupt-worker").status).toBe(0);
  expect(existsSync(file)).toBe(false);
});

it.each(["main", "review team"])("pins recovery to the requested project and graph %s despite inherited settings", (graph) => {
  const target = join(dir, "Bob's project");
  mkdirSync(target);
  msh("-C", target, "-g", graph, "init");
  msh("-C", dir, "-g", "other", "init");
  const other = join(dir, ".mshr", "graphs", "other", "worker.pid");
  const damaged = join(target, ".mshr", ...(graph === "main" ? [] : ["graphs", graph]), "worker.pid");
  writeFileSync(other, "{");
  writeFileSync(damaged, "{");
  const env = { ...process.env, MSHR_GRAPH: "other", MSHR_ROOT: dir };
  const call = spawnSync(process.execPath, [CLI, "-C", target, "-g", graph, "unlock"], { cwd: dir, env, encoding: "utf8" });
  const command = call.stderr.trim().split("before using ").at(-1)!;
  expect(command).toMatch(/^msh -C .* unlock --corrupt-worker$/);
  execFileSync("sh", ["-c", 'msh() { "$NODE" "$ENTRY" "$@"; }; ' + command], {
    cwd: dir, env: { ...env, NODE: process.execPath, ENTRY: CLI },
  });
  expect(existsSync(damaged)).toBe(false);
  expect(existsSync(other)).toBe(true);
  rmSync(other);
});

it("surfaces reshape failures in status and wait instead of reporting done", () => {
  writeFileSync(join(dir, "list.json"), JSON.stringify(["a"]));
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({
    version: 1,
    nodes: {
      list: { run: 'cat list.json > "$MSHR_RESULT"', inputs: ["list.json"], result: "names" },
      "work-{item}": { run: "echo {item}", inputs: [], each: { from: "list" } },
    },
  }));
  msh("plan");
  msh("run", "--foreground");
  msh("add", "work-b", "--run", "echo manual");
  writeFileSync(join(dir, "list.json"), JSON.stringify(["a", "b"]));
  msh("run", "--foreground");

  expect(json("wait", "--timeout", "1").reason).toBe("failed");
  expect(json("wait", "--timeout", "1").reason).toBe("idle");
  expect(msh("status")).toMatch(/✗ reshape \[expand:work-\{item\}:.*\]:.*work-b/);
  expect(Object.values(json("status").failedReshapes)).toEqual([expect.stringContaining("work-b")]);

  msh("rm", "work-b");
  msh("run", "--foreground");
  expect(json("wait", "--timeout", "1").reason).toBe("done");
  expect(json("status").failedReshapes).toBeUndefined();
});

it("exports expanded nodes without runtime templates and planner hashes", () => {
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({
    version: 1, nodes: {
      list: { run: `echo '["api"]' > "$MSHR_RESULT"`, result: "names" },
      "work-{item}": { run: "echo {item}", each: { from: "list" } },
      planner: { run: `echo '[{"op":"add","id":"later","node":{"run":"true"}}]' > "$MSHR_RESULT"`, planner: true },
    },
  }));
  msh("plan");
  msh("run", "--foreground");
  expect(json("graph").graph).toMatchObject({ templates: { "work-{item}": {} }, planned: { planner: expect.any(String) } });
  for (const graph of [parseYaml(msh("export")), json("export")]) {
    expect(graph.nodes).toMatchObject({ "work-api": { run: "echo api" }, later: { run: "true" } });
    expect(graph).not.toHaveProperty("templates");
    expect(graph).not.toHaveProperty("planned");
  }
});

it("prints a team removal patch error as JSON", () => {
  // Revalidation can reject a persisted graph created before the current validation rules.
  Store.init(dir).append({ type: "plan", graph: { version: 1, teams: { api: {} }, nodes: { a: { agent: "review", runner: "missing" } } } });
  const call = spawnSync(process.execPath, [CLI, "team", "rm", "api", "--json"], { cwd: dir, encoding: "utf8" });
  expect(call.status).toBe(1);
  expect(JSON.parse(call.stdout)).toEqual({ ok: false, errors: [{ node: "a", message: "unknown runner: missing" }] });
});

describe("node state", () => {
  // judge가 { go: false }를 남겨서 when이 걸린 노드는 모두 건너뛴다.
  const judge = { run: `printf '{"go":false}' > "$MSHR_RESULT"`, result: "go flag", inputs: [] };
  const when = { from: "judge", path: "go", truthy: true };

  it("does not report a failed optional dependency as something msh why waits for", () => {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: {
      opt: { run: "exit 1", optional: true, inputs: [] },
      down: { run: "echo d", needs: ["opt"], inputs: [] },
    } }));
    msh("plan");
    msh("run", "--foreground");
    expect(json("status").nodes).toMatchObject({ opt: { status: "failed" }, down: { status: "succeeded" } });
    const why = msh("why", "down");
    expect(why).not.toMatch(/waits for opt|not ready yet/);
    expect(why).toContain("opt will run again first");
  });

  it("counts skipped nodes as done in msh org and leaves them out of open work", () => {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, teams: { core: { owns: ["src/**"] } }, nodes: {
      judge,
      impl: { agent: "build it", team: "core", needs: ["judge"], when },
      check: { agent: "review it", role: "qa", needs: ["judge"], when },
      host: { agent: "decide", needs: ["judge"], when },
    } }));
    msh("plan");
    msh("run", "--foreground");
    expect(json("status").nodes).toMatchObject({ impl: { status: "skipped" }, check: { status: "skipped" }, host: { status: "skipped" } });
    const org = msh("org");
    expect(org).toContain("nodes: 1 (0 ready, 0 in progress, 1 done)");
    expect(org).not.toContain("role work");
    expect(org).not.toContain("lead (unassigned)");
  });

  it("puts the phase on every node of msh map --json", () => {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, teams: { core: { owns: ["src/**"] } }, nodes: {
      judge,
      skip: { run: "echo s", needs: ["judge"], when },
      bad: { run: "exit 1", inputs: [] },
      blk: { run: "echo b", needs: ["bad"] },
      opt: { run: "exit 1", optional: true, inputs: [] },
      host: { agent: "decide", needs: ["opt"] },
      impl: { agent: "build it", team: "core" },
      check: { agent: "review it", role: "qa" },
      after: { run: "echo a", needs: ["host"] },
    } }));
    msh("plan");
    msh("run", "--foreground");
    const phases = Object.fromEntries(json("map").nodes.map((n: { id: string; phase: string }) => [n.id, n.phase]));
    expect(phases).toEqual({
      judge: "done",
      skip: "done",
      bad: "failed",
      blk: "blocked",
      opt: "failed",
      host: "lead",
      impl: "member",
      check: "member",
      after: "pending",
    });
  });
});

it("starts the detached worker without the lead's client environment", () => {
  const markers = { MSHR_CLIENT: "codex", CLAUDECODE: "yes", T3CODE_THREAD_ID: "thread" };
  const command = 'printf "%s/%s/%s/%s" "${MSHR_CLIENT-unset}" "${CLAUDECODE-unset}" "${T3CODE_THREAD_ID-unset}" "$KEEP" > observed';
  writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { check: { run: command } } }));
  msh("plan");
  execFileSync(process.execPath, [CLI, "run"], { cwd: dir, env: { ...process.env, ...markers, KEEP: "kept" } });
  msh("wait", "--timeout", "10");
  expect(readFileSync(join(dir, "observed"), "utf8")).toBe("unset/unset/unset/kept");
});

it("warns on misspelled fields and refuses to install them in strict mode", () => {
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nnodes:\n  a: {run: "echo a", need: [], input: []}\n');
  expect(() => msh("plan", "--strict")).toThrow(/unknown node field.*need/);
  expect(existsSync(join(dir, ".mshr", "events.jsonl"))).toBe(false);
  const warnings = json("plan").warnings;
  expect(warnings.map((w: {message: string}) => w.message).join(" ")).toMatch(/needs.*inputs/);
  writeFileSync(join(dir, "mshr.yaml"), 'version: 1\nvars: {a: b}\nnodes:\n  a: {run: "echo a", inputs: []}\n');
  expect(() => msh("plan", "--strict")).toThrow(/error: unknown graph field: vars/);
  expect(msh("plan")).toContain("hints (not errors):\n  unknown graph field: vars");
});

it("offers CI exit codes without changing the default foreground behavior", () => {
  for (const [node, exit, outcome] of [
    [{ run: "exit 1", optional: true }, 0, "done"],
    [{ run: "exit 1" }, 1, "failed"],
    [{ agent: "review" }, 3, "incomplete"],
  ] as const) {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { a: node } }));
    msh("plan");
    const r = spawnSync(process.execPath, [CLI, "run", "--foreground", "--strict", "--json"], { cwd: dir, encoding: "utf8" });
    expect(r.status).toBe(exit);
    expect(JSON.parse(r.stdout).outcome).toBe(outcome);
    if (exit === 1) expect(json("run", "--foreground").nodes.a.status).toBe("failed");
  }
}, 15_000);

describe("msh stop", () => {
  const until = async (cond: () => boolean) => {
    for (const end = Date.now() + 8000; !cond(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error("timed out");
  };
  const lines = () => (existsSync(join(dir, "pids")) ? readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map(Number) : []);
  const gone = (pid: number) => !alive(pid) || (process.platform === "linux" && /\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8")));
  const plan = (run = "echo $$ >> pids; exec sleep 60") => {
    writeFileSync(join(dir, "mshr.yaml"), JSON.stringify({ version: 1, nodes: { a: { run } } }));
    msh("plan");
  };

  it("stops a background run and says how to continue", async () => {
    plan();
    expect(json("stop")).toMatchObject({ ok: true, stopped: [], paused: false });
    msh("run");
    await until(() => lines().length === 1);
    expect(msh("stop")).toBe("stopped: a. the graph is on hold. continue: msh run\n");
    expect(gone(lines()[0]!)).toBe(true);
    expect(workerPids(dir)).toEqual([]);
    expect(json("status")).toMatchObject({ stopped: true, nodes: { a: { status: "pending" } } });
    expect(msh("status")).toContain("stopped: nothing new starts until msh run");
    expect(msh("wait", "--timeout", "0")).toContain("the run is stopped. continue: msh run");
    msh("run");
    await until(() => lines().length === 2);
    expect(msh("stop", "a")).toContain("run again: msh rerun a");
    expect(json("status").nodes.a).toMatchObject({ status: "failed", summary: "stopped with msh stop" });
    expect(spawnSync(process.execPath, [CLI, "stop", "a"], { cwd: dir, encoding: "utf8" })).toMatchObject({ status: 1, stderr: "msh: a is not running (failed). Nothing was stopped\n" });
  });

  it("does not run a command twice after the worker was killed", async () => {
    plan();
    msh("run");
    await until(() => lines().length === 1);
    process.kill(workerPids(dir)[0]!, "SIGKILL");
    msh("run");
    await until(() => lines().length === 2);
    expect(gone(lines()[0]!)).toBe(true);
    msh("stop");
    expect(lines().every(gone)).toBe(true);
  });

  it.skipIf(process.platform === "win32")("does not run a command twice when the worker is killed before it recorded the process", async () => {
    plan("echo ran >> ran");
    // 명령을 띄운 워커가 그 프로세스를 적으려는 순간에 죽는다.
    const die = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, ...rest) => {
        if (!String(path).includes("/processes/")) return write(path, ...rest);
        write("killed", "");
        process.kill(process.pid, "SIGKILL");
      };
      syncBuiltinESMExports();`;
    execFileSync(process.execPath, [CLI, "run"], { cwd: dir, env: { ...process.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(die)}` } });
    await until(() => existsSync(join(dir, "killed")) && workerPids(dir).length === 0);
    msh("run");
    await until(() => json("status").nodes.a.status === "succeeded");
    await new Promise((r) => setTimeout(r, 200));
    expect(readFileSync(join(dir, "ran"), "utf8")).toBe("ran\n");
  });

  it("ends the commands of a foreground run on Ctrl-C", async () => {
    plan();
    const child = execFile(process.execPath, [CLI, "run", "--foreground"], { cwd: dir });
    const exited = new Promise<number | null>((r) => child.on("exit", r));
    await until(() => lines().length === 1);
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    expect(gone(lines()[0]!)).toBe(true);
    expect(json("status").stopped).toBe(true);
  });
});

it("ends msh mcp quietly when the app that reads its answers is gone", async () => {
  const child = spawn(process.execPath, [CLI, "mcp"], { cwd: dir });
  let errors = "";
  child.stderr.on("data", (d) => (errors += d));
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>((r) => child.on("close", r));
  const ask = (id: number) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }) + "\n");
  ask(1);
  await new Promise((r) => child.stdout.once("data", r));
  child.stdout.destroy();
  ask(2);
  ask(3);
  expect(await exited).toBe(0);
  expect(errors).toBe("");
});
