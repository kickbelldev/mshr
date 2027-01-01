import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { readKeyRecord } from "./key-record.js";
import { planWarnings, validateGraph } from "./graph.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-env-inputs-"));
  store = Store.init(root);
});
afterEach(() => {
  delete process.env.MSHR_TEST_MODE;
  rmSync(root, { recursive: true, force: true });
});

const graph = (node: NodeSpec): GraphSpec => ({ version: 1, nodes: { check: node } });
const node = () => deriveState(store.events()).nodes.get("check")!;
const run = async () => {
  store.append({ type: "reset" });
  await runWorker(store, { pollMs: 10 });
};
describe("envInputs", () => {
  const check: NodeSpec = { run: 'test "$MSHR_TEST_MODE" = ok', inputs: [], envInputs: ["MSHR_TEST_MODE"] };

  it("reruns when a listed variable changes, says which, and records no value", async () => {
    process.env.MSHR_TEST_MODE = "ok";
    store.append({ type: "plan", graph: graph(check) });
    await run();
    await run();
    expect(node().status).toBe("cached");
    process.env.MSHR_TEST_MODE = "secret-value";
    expect(explainNode(store, deriveState(store.events()), "check").now.reasons).toEqual(["environment variables changed: MSHR_TEST_MODE"]);
    await run();
    expect(node().status).toBe("failed");
    expect(readKeyRecord(store, "check")!.reasons).toEqual(["environment variables changed: MSHR_TEST_MODE"]);
    expect(readFileSync(join(store.runDir("check"), "key.json"), "utf8")).not.toContain("secret-value");
  });

  it("tells an unset variable from an empty one", async () => {
    store.append({ type: "plan", graph: graph({ ...check, run: "true" }) });
    await run();
    process.env.MSHR_TEST_MODE = "";
    await run();
    expect(node().status).toBe("succeeded");
  });

  it("uses the node's own env over the inherited value, as the command does", async () => {
    process.env.MSHR_TEST_MODE = "bad";
    store.append({ type: "plan", graph: graph({ ...check, env: { MSHR_TEST_MODE: "ok" } }) });
    await run();
    process.env.MSHR_TEST_MODE = "worse";
    await run();
    expect(node().status).toBe("cached");
  });

  it("warns when a cached command reads a variable that is not listed", () => {
    const warned = (n: NodeSpec) => planWarnings(graph(n)).map((w) => w.message).join();
    const run = 'test "$MODE" = ok && echo ${API_URL:-none}';
    expect(warned({ run, inputs: [] })).toMatch(/reads \$MODE, \$API_URL.*envInputs: \[MODE, API_URL\]/);
    expect(warned({ run, inputs: [], envInputs: ["MODE"], env: { API_URL: "x" } })).toBe("");
    // 캐시하지 않는 노드는 늘 다시 돈다.
    expect(warned({ run })).toBe("");
  });

  it("does not warn about variables the command sets, quotes or gets from msh", () => {
    const runs = [
      "for f in a b; do echo $f; done",
      "X=1; echo $X",
      "ls | while read -r line; do echo $line; done",
      `echo '$Y' "\\$Z"`,
      'echo {} > "$MSHR_RESULT"; ls $HOME',
    ];
    for (const run of runs) expect(planWarnings(graph({ run, inputs: [] }))).toEqual([]);
  });

  it("takes names, not assignments", () => {
    expect(validateGraph(graph({ ...check, envInputs: ["A=1"] })).map((e) => e.message).join()).toMatch(/environment variable names/);
  });
});
