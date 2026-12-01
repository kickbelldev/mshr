import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// 빌드된 CLI로 실제 백그라운드 워커까지 포함한 흐름을 확인한다 (pnpm test가 먼저 빌드한다).
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let dir: string;
const msh = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
const json = (...args: string[]) => JSON.parse(msh(...args, "--json"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-cli-"));
});
// 백그라운드 워커가 막 끝나며 .mshr에 쓰는 중일 수 있다 (macOS에서 ENOTEMPTY).
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("msh", () => {
  it("prints the package version and the bundled skill", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(msh("--version").trim()).toBe(pkg.version);
    expect(msh("skill")).toMatch(/^---\nname: mshr\n/);
    expect(existsSync(msh("skill", "--path").trim())).toBe(true);
    expect(msh("skill", "teams")).toMatch(/^# mshr: teams/);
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

  it("hands every ready agent node to client subagents and sets up the client", () => {
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
nodes:
  build: { run: "echo built" }
  a: { agent: "part a", needs: [build], model: fast }
  b: { agent: "part b", needs: [build] }
  ship: { run: "echo shipped", needs: [a, b] }
`,
    );
    msh("plan");
    msh("run");
    expect(json("wait", "--timeout", "10").reason).toBe("agent");
    // 환경의 MSHR_GRAPH가 다른 그래프여도, -g main으로 고른 그래프를 서브에이전트 명령에 그대로 남긴다
    const r = JSON.parse(
      execFileSync(process.execPath, [CLI, "-g", "main", "next", "--all", "--client", "claude-code", "--json"], { cwd: dir, encoding: "utf8", env: { ...process.env, MSHR_GRAPH: "api" } }),
    );
    expect(r.tasks[0].prompt).toMatch(/ msh -g main done /);
    expect(r.client).toBe("claude-code");
    expect(r.hint).toMatch(/2 times in ONE message/);
    expect(r.tasks.map((t: { id: string }) => t.id).sort()).toEqual(["a", "b"]);
    const a = r.tasks.find((t: { id: string }) => t.id === "a");
    expect(a.dispatch).toMatchObject({ tool: "Agent", subagent_type: "general-purpose", model: "haiku", description: "msh a" });
    expect(a.dispatch.prompt).toMatch(/MSHR_ROOT=\S+ msh -g main done a --claim \S+ --summary/);
    expect(json("status").nodes.a).toMatchObject({ status: "claimed" });
    // 서브에이전트가 일하는 동안 wait는 idle로 돌아오지 않는다
    expect(json("wait", "--timeout", "1").reason).toBe("timeout");
    expect(() => msh("done", "a", "--claim", "not-mine", "--summary", "x")).toThrow(/no longer assigned to you/);
    expect(() => msh("next", "--all", "--lease", "5m")).toThrow(/--lease takes minutes as a number/);
    expect(() => msh("fail", "a", "--claim", "not-mine", "--reason", "x")).toThrow(/no longer assigned to you/);
    expect(() => msh("next", "--all", "--client", "constructor")).toThrow(/unknown client: constructor/);
    // 서브에이전트가 하듯 직접 done
    msh("done", "a", "--summary", "A");
    msh("done", "b", "--summary", "B");
    expect(json("wait", "--timeout", "10").reason).toBe("done");

    expect(msh("connect", "claude-code")).toContain("wrote .claude/agents/mshr-step.md");
    expect(msh("connect", "codex")).toContain("wrote .codex/agents/mshr_step_fast.toml");
    writeFileSync(join(dir, ".codex/agents/mshr_step.toml"), "mine");
    expect(msh("connect", "codex")).toContain("kept .codex/agents/mshr_step.toml");
    expect(readFileSync(join(dir, ".codex/agents/mshr_step.toml"), "utf8")).toBe("mine");
    // 클라이언트 감지 환경 변수가 없으면 인자 없는 connect는 목록을 보여 준다
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !["MSHR_CLIENT", "CLAUDECODE", "CODEX_SANDBOX", "CODEX_THREAD_ID"].includes(k)));
    const list = execFileSync(process.execPath, [CLI, "connect"], { cwd: dir, encoding: "utf8", env: clean });
    expect(list).toMatch(/^usage: msh connect <client>\n {2}claude-code .*\n {2}codex /);
    expect(msh("skill", "clients")).toMatch(/^# mshr: agent nodes as subagents/);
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
    msh("done", "review", "--summary", "fine");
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
    writeFileSync(join(dir, "fake-term.mjs"), `export default { name: "fake", spawn: (o) => o.name, send() {}, read: () => "", alive: () => true, close() {}, attachHint: () => "" };\n`);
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
    const member = JSON.parse(m(dir, "members", "--json")).members ?? JSON.parse(readFileSync(join(dir, ".mshr", "members.json"), "utf8"));
    const wt = member["t-dev-1"].worktree as string;
    expect(wt).toContain(join(dir, ".wt"));
    const task = JSON.parse(m(wt, "work", "--as", "t-dev-1", "--timeout", "5", "--json")).task;
    expect(task.id).toBe("edit");
    writeFileSync(join(wt, "a.txt"), "one\ntwo\n");
    writeFileSync(join(wt, "b.txt"), "not my team\n");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n"); // 본 트리는 아직 그대로
    m(wt, "done", "edit", "--summary", "added two");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("not my team\n");
    expect(m(dir, "org")).toContain("b.txt [u]");
    expect(run("git", "log", "--oneline").trim().split("\n")).toHaveLength(1);
    m(dir, "members", "down");
    expect(existsSync(wt)).toBe(false);
  });
  it("redoing a failed member node does not apply or free the member's current work", () => {
    const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
    run("git", "init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".mshr\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "fake-term.mjs"), `export default { name: "fake", spawn: (o) => o.name, send() {}, read: () => "", alive: () => true, close() {}, attachHint: () => "" };\n`);
    run("git", "add", "-A");
    run("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    writeFileSync(
      join(dir, "mshr.yaml"),
      `version: 1
teams:
  t: { owns: ["a.txt"] }
org: { isolation: worktree }
nodes:
  first: { agent: "try something", team: t, role: dev }
  second: { agent: "append two to a.txt", team: t, role: dev }
`,
    );
    const env = { ...process.env, MSHR_WORKTREES: join(dir, ".wt") };
    const m = (cwd: string, ...args: string[]) =>
      execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...env, MSHR_ROOT: dir } });
    const members = () => JSON.parse(readFileSync(join(dir, ".mshr", "members.json"), "utf8"));
    m(dir, "plan");
    m(dir, "members", "up", "--team", "t", "--role", "dev", "--agent", "true", "--term", "./fake-term.mjs");
    const wt = members()["t-dev-1"].worktree as string;
    expect(JSON.parse(m(wt, "work", "--as", "t-dev-1", "--timeout", "5", "--json")).task.id).toBe("first");
    m(wt, "fail", "first", "--reason", "gave up");
    expect(members()["t-dev-1"]).toMatchObject({ state: "idle" });
    // 멤버는 다음 작업 second를 받아 일하는 중
    expect(JSON.parse(m(wt, "work", "--as", "t-dev-1", "--timeout", "5", "--json")).task.id).toBe("second");
    writeFileSync(join(wt, "a.txt"), "one\ntwo\n");
    // 리드가 실패한 first를 직접 끝내도 멤버의 second 작업 공간은 반영되지 않고, 멤버도 풀리지 않는다
    m(dir, "done", "first", "--summary", "done by hand");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n");
    expect(members()["t-dev-1"]).toMatchObject({ state: "busy", task: "second" });
    m(wt, "done", "second", "--summary", "added two");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(members()["t-dev-1"]).toMatchObject({ state: "idle" });
    // 없는 노드면 --file을 읽기 전에 거절한다
    for (const cmd of ["done", "fail"]) {
      const r = spawnSync(process.execPath, [CLI, cmd, "nope", "--file", join(dir, "missing.txt")], { cwd: dir, encoding: "utf8", env });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("not an agent node: nope");
      expect(r.stderr).not.toContain("ENOENT");
    }
    m(dir, "members", "down");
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
  });
  it("says when an edit releases a claimed node, and names a missing named graph", () => {
    writeFileSync(join(dir, "mshr.yaml"), `version: 1\nnodes:\n  src: { run: "echo v1" }\n  rev: { agent: "review", needs: [src] }\n`);
    msh("plan");
    msh("run", "--foreground");
    expect(json("next").task.id).toBe("rev");
    expect(msh("rerun", "src")).toMatch(/claims released \(upstream changed\): rev/);
    const env = { ...process.env, MSHR_GRAPH: "nope" };
    expect(() => execFileSync(process.execPath, [CLI, "status"], { cwd: dir, encoding: "utf8", env, stdio: "pipe" })).toThrow(
      /named graph "nope" \(from MSHR_GRAPH\) not found/,
    );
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
    // 멤버 정보는 msh work가 쓰는 것과 같은 파일에 직접 둔다 (터미널 없이).
    const mpath = join(dir, ".mshr", "members.json");
    const now = new Date().toISOString();
    writeFileSync(mpath, JSON.stringify({ "u-be": { team: "users", roles: ["backend"], state: "busy", lastSeen: now } }));
    expect(msh("work", "--as", "u-be", "--timeout", "5")).toContain("u1");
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
    msh("done", "u1", "--summary", "ok");
    expect(msh("show", "u1")).toMatch(/succeeded/);
    // 이제 멤버가 없는 팀은 지울 수 있다.
    msh("team", "add", "spare");
    msh("team", "rm", "spare");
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
