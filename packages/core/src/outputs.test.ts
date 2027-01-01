import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { explainNode, renderExplanation } from "./explain.js";
import { readKeyRecord } from "./key-record.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-outputs-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const plan = (graph: GraphSpec) => store.append({ type: "plan", graph });
const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));
const rerunAll = async () => {
  store.append({ type: "reset" });
  await runWorker(store);
};

describe("outputs", () => {
  // build는 로그가 늘 같지만 만드는 파일 내용은 src에 따라 다르다.
  const graph: GraphSpec = {
    version: 1,
    nodes: {
      build: { run: "mkdir -p dist && cp src.txt dist/out.txt && echo built", inputs: ["src.txt"], outputs: ["dist/**"] },
      test: { run: "cat dist/out.txt", needs: ["build"], inputs: [] },
    },
  };

  it("fails a node whose declared outputs are missing", async () => {
    plan({ version: 1, nodes: { build: { run: "echo nothing", inputs: [], outputs: ["dist/**"] } } });
    await runWorker(store);
    const ns = deriveState(store.events()).nodes.get("build")!;
    expect(ns.status).toBe("failed");
    expect(ns.summary).toMatch(/declared outputs were not produced/);
  });

  it("reruns a cached node when its outputs were deleted", async () => {
    writeFileSync(join(root, "src.txt"), "1");
    plan(graph);
    await runWorker(store);
    rmSync(join(root, "dist"), { recursive: true });
    await rerunAll();
    expect(statuses()).toEqual({ build: "succeeded", test: "cached" });
    expect(readKeyRecord(store, "build")!.reasons.join(" ")).toMatch(/outputs were changed or removed/);
  });

  it("lets downstream see changed outputs even when the log is the same", async () => {
    writeFileSync(join(root, "src.txt"), "1");
    plan(graph);
    await runWorker(store);
    writeFileSync(join(root, "src.txt"), "2");
    await rerunAll();
    expect(statuses()).toEqual({ build: "succeeded", test: "succeeded" });
  });

  it("keeps the old behaviour without outputs (same log, downstream cached)", async () => {
    writeFileSync(join(root, "src.txt"), "1");
    const { outputs: _o, ...build } = graph.nodes.build!;
    plan({ version: 1, nodes: { ...graph.nodes, build } });
    await runWorker(store);
    writeFileSync(join(root, "src.txt"), "2");
    await rerunAll();
    expect(statuses()).toEqual({ build: "succeeded", test: "cached" });
  });

  it("refuses msh done when an agent node did not write its outputs", async () => {
    plan({ version: 1, nodes: { write: { agent: "write notes.md", outputs: ["notes.md"] } } });
    await runWorker(store);
    const t = claimNext(store)!;
    expect(() => completeAgent(store, "write", { claim: t.claim!, summary: "done" })).toThrow(/no file matches/);
    writeFileSync(join(root, "notes.md"), "hi");
    completeAgent(store, "write", { claim: t.claim!, summary: "done" });
    expect(statuses()).toEqual({ write: "succeeded" });
  });
});

describe("explainNode", () => {
  it("does not wait for a failed optional dependency, as launchable does not", async () => {
    plan({ version: 1, nodes: { opt: { run: "exit 1", optional: true, inputs: [] }, down: { run: "echo d", needs: ["opt"], inputs: [] } } });
    await runWorker(store);
    expect(statuses()).toEqual({ opt: "failed", down: "succeeded" });
    const e = explainNode(store, deriveState(store.events()), "down");
    expect(e.now.waitingFor).toEqual([]);
    expect(e.now.reasons.join(" ")).not.toMatch(/waits for/);
    // 실패한 결과는 캐시되지 않으니 다음 run은 opt를 다시 돌리고, down은 그 출력이 바뀔 때만 다시 돈다.
    expect(e.now.reasons).toEqual(["opt will run again first; this node reruns only if its output changes"]);
  });

  it("explains when a conditional downstream node was skipped because an optional upstream failed", async () => {
    plan({
      version: 1,
      nodes: {
        opt: { run: "exit 1", optional: true, result: "approved", inputs: [] },
        down: { run: "echo d", needs: ["opt"], when: { from: "opt", path: "approved" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ opt: "failed", down: "skipped" });
    const e = explainNode(store, deriveState(store.events()), "down");
    expect(e.now.waitingFor).toEqual([]);
    expect(e.now.upToDate).toBe(false);
    expect(e.now.skipped).toBeFalsy();
    expect(e.now.reasons[0]).toMatch(/opt\.approved is set was false/);
    expect(e.now.reasons[1]).toBe("opt will run again first; this node runs only if its condition becomes true");
    const rendered = renderExplanation(e);
    expect(rendered).toContain("it may run again");
    expect(rendered).not.toContain("will run it again");
  });

  it("explains when a conditional node will be skipped again on cached upstream", async () => {
    plan({
      version: 1,
      nodes: {
        gate: { run: 'echo \'{"approved":false}\' > "$MSHR_RESULT"', result: "approved", inputs: [] },
        down: { run: "echo d", needs: ["gate"], when: { from: "gate", path: "approved" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ gate: "succeeded", down: "skipped" });
    const e = explainNode(store, deriveState(store.events()), "down");
    expect(e.now.upToDate).toBe(false);
    expect(e.now.skipped).toBe(true);
    expect(e.now.reasons[0]).toMatch(/gate\.approved is set was false/);
    expect(renderExplanation(e)).toContain("will skip it");
  });

  it("checks only when.from when explaining a skipped conditional node with multiple dependencies", async () => {
    plan({
      version: 1,
      nodes: {
        gate: { run: 'echo \'{"approved":false}\' > "$MSHR_RESULT"', result: "approved", inputs: [] },
        tick: { run: "echo tick" },
        down: { run: "echo d", needs: ["gate", "tick"], when: { from: "gate", path: "approved" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ gate: "succeeded", tick: "succeeded", down: "skipped" });
    const e = explainNode(store, deriveState(store.events()), "down");
    expect(e.now.waitingFor).toEqual([]);
    expect(e.now.upToDate).toBe(false);
    expect(e.now.skipped).toBe(true);
    expect(e.now.reasons).toHaveLength(1);
    expect(e.now.reasons[0]).toMatch(/gate\.approved is set was false/);
    const rendered = renderExplanation(e);
    expect(rendered).toContain("will skip it");
    expect(rendered).not.toContain("it may run again");
    expect(rendered).not.toContain("tick");

    await rerunAll();
    expect(statuses()).toEqual({ gate: "cached", tick: "succeeded", down: "skipped" });
  });

  it("predicts skip when all dependencies were skipped and the node's own when source cannot rerun", async () => {
    plan({
      version: 1,
      nodes: {
        gate: { run: 'echo \'{"approved":false}\' > "$MSHR_RESULT"', result: "approved", inputs: [] },
        stable: { run: "echo stable", needs: ["gate"], when: { from: "gate", path: "approved" }, result: "approved" },
        trigger: { run: 'if [ -f go ]; then echo \'{"ok":true}\' > "$MSHR_RESULT"; else echo \'{"ok":false}\' > "$MSHR_RESULT"; fi', result: "ok" },
        maybe: { run: "echo maybe", needs: ["trigger"], when: { from: "trigger", path: "ok" } },
        "only-if-stable": { run: "echo final", needs: ["stable", "maybe"], when: { from: "stable", path: "approved" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ gate: "succeeded", stable: "skipped", trigger: "succeeded", maybe: "skipped", "only-if-stable": "skipped" });
    const e = explainNode(store, deriveState(store.events()), "only-if-stable");
    expect(e.now.waitingFor).toEqual([]);
    expect(e.now.upToDate).toBe(false);
    expect(e.now.skipped).toBe(true);
    expect(e.now.reasons).toHaveLength(1);
    expect(e.now.reasons[0]).toMatch(/stable\.approved is set was false/);
    const rendered = renderExplanation(e);
    expect(rendered).toContain("will skip it");
    expect(rendered).not.toContain("it may run again");
    expect(rendered).not.toContain("maybe");

    writeFileSync(join(root, "go"), "1");
    await rerunAll();
    expect(statuses()).toEqual({ gate: "cached", stable: "skipped", trigger: "succeeded", maybe: "succeeded", "only-if-stable": "skipped" });
  });

  it("says which input changed and whether the next run uses the cache", async () => {
    writeFileSync(join(root, "a.txt"), "1");
    plan({ version: 1, nodes: { check: { run: "cat a.txt", inputs: ["*.txt"] }, loose: { run: "echo x" } } });
    await runWorker(store);
    let e = explainNode(store, deriveState(store.events()), "check");
    expect(e.last!.reasons[0]).toMatch(/first run/);
    expect(e.now.upToDate).toBe(true);

    writeFileSync(join(root, "a.txt"), "2");
    writeFileSync(join(root, "b.txt"), "new");
    e = explainNode(store, deriveState(store.events()), "check");
    expect(e.now.upToDate).toBe(false);
    expect(e.now.reasons.join(" ")).toMatch(/a\.txt \(modified\).*b\.txt \(added\)/);

    await rerunAll();
    e = explainNode(store, deriveState(store.events()), "check");
    expect(e.last!.decision).toBe("ran");
    expect(e.last!.reasons.join(" ")).toMatch(/a\.txt \(modified\)/);
    expect(explainNode(store, deriveState(store.events()), "loose").now.reasons[0]).toMatch(/no inputs/);
  });

  it("names the upstream node whose output changed", async () => {
    writeFileSync(join(root, "a.txt"), "1");
    plan({ version: 1, nodes: { up: { run: "cat a.txt", inputs: ["a.txt"] }, down: { run: "echo d", needs: ["up"], inputs: [] } } });
    await runWorker(store);
    writeFileSync(join(root, "a.txt"), "2");
    await rerunAll();
    expect(readKeyRecord(store, "down")!.reasons).toEqual(["up's output changed"]);
  });
});
