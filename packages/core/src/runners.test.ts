import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker } from "./engine.js";
import { validateGraph } from "./graph.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-runner-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));

describe("headless agent runners", () => {
  it("runs agent nodes in parallel up to the runner's max", async () => {
    const graph: GraphSpec = {
      version: 1,
      runner: "fake",
      runners: { fake: { command: 'cat > /dev/null; sleep 0.3; echo "done $MSHR_NODE"', max: 2 } },
      nodes: {
        a: { agent: "do a" },
        b: { agent: "do b" },
        c: { agent: "do c" },
        join: { run: "echo joined", needs: ["a", "b", "c"] },
      },
    };
    expect(validateGraph(graph)).toEqual([]);
    store.append({ type: "plan", graph });
    const t0 = Date.now();
    await runWorker(store, { pollMs: 20 });
    const elapsed = Date.now() - t0;
    expect(statuses()).toEqual({ a: "succeeded", b: "succeeded", c: "succeeded", join: "succeeded" });
    // max 2: 두 번에 나눠 실행 (~0.6초). 직렬이면 ~0.9초, 상한이 없으면 ~0.3초.
    expect(elapsed).toBeGreaterThan(550);
    expect(elapsed).toBeLessThan(880);
    expect(deriveState(store.events()).nodes.get("a")?.summary).toContain("done a");
  });

  it("passes the instruction and upstream summaries in the prompt", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { echo: "cat" },
        nodes: { t: { run: "echo 7 tests passed" }, review: { agent: "review it", runner: "echo", needs: ["t"] } },
      },
    });
    await runWorker(store);
    const prompt = readFileSync(join(store.dir, "runs", "review", "prompt.md"), "utf8");
    expect(prompt).toContain("review it");
    expect(prompt).toContain("7 tests passed");
  });

  it("treats a FAILED: summary or a non-zero exit as failure", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { giveup: 'cat >/dev/null; echo "FAILED: spec is ambiguous"', crash: "exit 3" },
        nodes: {
          a: { agent: "x", runner: "giveup" },
          b: { agent: "y", runner: "crash" },
          after: { run: "echo", needs: ["a"] },
        },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "failed", b: "failed", after: "blocked" });
  });

  it("keeps host as the default and caches runner results", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { fake: "cat >/dev/null; echo ok" },
        nodes: { h: { agent: "host does this" }, r: { agent: "runner does this", runner: "fake" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ h: "ready", r: "succeeded" });
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ h: "ready", r: "cached" });
  });

  it("rejects unknown runners", () => {
    expect(validateGraph({ version: 1, nodes: { a: { agent: "x", runner: "nope" } } })[0]?.message).toContain(
      "unknown runner",
    );
  });
});

describe("rerun with a note", () => {
  it("adds the note to the retried agent's prompt and re-runs downstream", async () => {
    const { patchGraph } = await import("./patch.js");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { fake: 'cat "$MSHR_PROMPT_FILE" > /dev/null; echo attempt' },
        nodes: { impl: { agent: "implement", runner: "fake" }, check: { run: "echo checked", needs: ["impl"] } },
      },
    });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "impl", note: "test X failed: off by one" }]);
    await runWorker(store);
    const prompt = readFileSync(join(store.dir, "runs", "impl", "prompt.md"), "utf8");
    expect(prompt).toContain("off by one");
    expect(store.events().filter((e) => e.type === "start" && e.id === "check")).toHaveLength(2);
  });
});
