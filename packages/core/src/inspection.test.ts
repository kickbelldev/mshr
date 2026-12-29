import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimNext } from "./agent.js";
import { diagnoseGraph } from "./doctor.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { resumeGraph } from "./resume.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
const plan = (nodes: GraphSpec["nodes"]) => store.append({ type: "plan", graph: { version: 1, nodes } });
const write = (path: string, text = "data") => writeFileSync(join(store.root, path), text);
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr inspect "));
  store = Store.init(root);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("isolates ordinary commands while preserving overrides, data files and headless context", async () => {
  vi.stubEnv("MSHR_GRAPH", "outer");
  vi.stubEnv("MSHR_ROOT", join(root, "outer"));
  const echo = 'printf "%s/%s/%s" "$MSHR_GRAPH" "$MSHR_ROOT" "$MSHR_NODE"';
  store.append({ type: "plan", graph: {
    version: 1, runners: { inspect: { command: echo } },
    nodes: {
      plain: { run: 'test -f "$MSHR_UPSTREAM" && echo 42 > "$MSHR_RESULT" && ' + echo },
      explicit: { run: echo, env: { MSHR_GRAPH: "inner", MSHR_ROOT: "local" } },
      agent: { agent: "inspect", runner: "inspect" },
    },
  } });
  await runWorker(store);
  const nodes = deriveState(store.events()).nodes;
  expect(nodes.get("plain")).toMatchObject({ status: "succeeded", result: 42, summary: "exit 0\n//plain" });
  expect(nodes.get("explicit")?.summary).toBe("exit 0\ninner/local/explicit");
  // 물려받은 값이 아니라 지금 도는 그래프: 말하는 명령(msh ask)이 이것으로 대상을 찾는다.
  expect(nodes.get("agent")?.summary).toContain(`main/${store.root}/agent`);
  expect(process.env.MSHR_GRAPH).toBe("outer");
});

it("reports a named graph without consuming alerts, claiming tasks or printing private fields", async () => {
  vi.stubEnv("MSHR_GRAPH", "named");
  store = Store.init(root);
  plan({ a: { agent: "secret instruction" }, b: { agent: "next" }, bad: { run: "echo private-log; exit 1" },
    child: { run: "true", needs: ["bad"] }, leaf: { agent: "report", needs: ["child"] } });
  store.append({ type: "reset" });
  await runWorker(store);
  const claim = claimNext(store, { only: "a" })!.claim!;
  const before = readdirSync(store.dir, { recursive: true });
  const journal = readFileSync(store.eventsPath);
  const report = resumeGraph(store)!;
  expect(report).toMatchObject({ graph: "named", outcome: "failed", started: true });
  expect(report.outstanding).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "leaf", blockedBy: ["bad"] }),
    expect.objectContaining({ id: "a", status: "claimed" }),
    expect.objectContaining({ id: "b", phase: "lead" }),
  ]));
  expect(report.next.map(n => n.command)).toEqual([
    `msh -C '${store.root}' -g named show bad`, `msh -C '${store.root}' -g named next`,
  ]);
  for (const secret of [claim, "secret instruction", "private-log", "takeover"]) expect(JSON.stringify(report)).not.toContain(secret);
  expect(readdirSync(store.dir, { recursive: true })).toEqual(before);
  expect(readFileSync(store.eventsPath)).toEqual(journal);
});

it("keeps optional failures non-blocking, considers only current edits and pins main", async () => {
  plan({ soft: { run: "exit 1", optional: true } });
  expect(resumeGraph(store)?.next[0]?.command).toContain("-g main run");
  applyEdits(store, [{ op: "add", id: "ok", node: { run: "true", needs: ["soft"] } }]);
  store.append({ type: "reset" });
  await runWorker(store);
  expect(resumeGraph(store)).toMatchObject({ outcome: "done", lastPatch: { added: ["ok"] }, next: [] });
  plan({ fresh: { run: "true" } });
  expect(resumeGraph(store)?.lastPatch).toBeUndefined();
});

it("separates unavailable Git and missing inputs from changed or missing outputs", async () => {
  plan({ build: { run: "echo hi > out", inputs: ["missing/**"], outputs: ["out"] } });
  expect(diagnoseGraph(store)).toMatchObject({ git: "unavailable", changed: null, warnings: [{ code: "empty-inputs" }] });
  await runWorker(store);
  expect(diagnoseGraph(store)?.warnings).toHaveLength(1);
  write("out", "drift");
  expect(diagnoseGraph(store)?.warnings.at(-1)?.code).toBe("output-drift");
  rmSync(join(root, "out"));
  expect(diagnoseGraph(store)?.warnings.at(-1)?.message).toContain("missing");
});

it("checks staged, dirty and untracked paths in a Git subdirectory against the actual cache globs", () => {
  git("init", "-q");
  mkdirSync(join(root, "project"));
  store = Store.init(join(root, "project"));
  plan({ a: { run: "true", inputs: ["*.ts", "!excluded.ts"] } });
  for (const path of ["covered.ts", "edited", "gone"]) write(path);
  git("add", "project/covered.ts", "project/edited", "project/gone");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
  write("edited", "updated");
  write("covered.ts", "updated");
  rmSync(join(store.root, "gone"));
  write("excluded.ts");
  write("new\nfile");
  write("staged");
  git("add", "project/staged");
  writeFileSync(join(root, "elsewhere"), "ignore");
  expect(diagnoseGraph(store)).toMatchObject({
    git: "available", changed: 6, uncovered: ["edited", "excluded.ts", "new\nfile", "staged"], removed: ["gone"], warnings: [],
  });
});
