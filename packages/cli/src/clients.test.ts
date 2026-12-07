import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CLIENT_ENV, detectClient } from "./connectors.js";
import { tempDir } from "./testdir.js";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let dir: string;
// 클라이언트를 짐작하는 환경 변수는 지운다 (이 테스트를 Claude Code나 Codex 안에서 돌려도 같게).
const env = () => {
  const e = { ...process.env };
  for (const k of [...CLIENT_ENV, "MSHR_ROOT", "MSHR_GRAPH"]) delete e[k];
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
      const done = (t.dispatch.prompt as string).split("\n").find((l) => l.startsWith("- done: "))!.slice("- done: ".length);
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
    expect(detectClient({ CLAUDECODE: "1" })).toBe("claude-code");
    expect(detectClient({ CODEX_THREAD_ID: "t" })).toBe("codex");
    // T3 Code 스레드의 에이전트는 Claude Code/Codex 표시도 남긴다: T3가 먼저다.
    expect(detectClient({ T3CODE_THREAD_ID: "th", CLAUDECODE: "1" })).toBe("t3code");
    expect(detectClient({ T3CODE_THREAD_ID: "th", MSHR_CLIENT: "claude-code" })).toBe("claude-code");
    expect(detectClient({ ANTIGRAVITY_AGENT: "1" })).toBe("antigravity");
    expect(detectClient({})).toBeUndefined();
  });
});
