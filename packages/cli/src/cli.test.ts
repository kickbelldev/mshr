import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("msh", () => {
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
});
