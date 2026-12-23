import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker } from "./engine.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-cache-inputs-"));
  store = Store.init(root);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const put = (text: string) => writeFileSync(join(root, "in.txt"), text);
const graph = (node: NodeSpec): GraphSpec => ({ version: 1, nodes: { check: node } });
const node = () => deriveState(store.events()).nodes.get("check")!;
const run = async () => {
  store.append({ type: "reset" });
  await runWorker(store, { pollMs: 10 });
};
/** 명령이 스스로 시작을 알리고 기다리므로 도는 도중의 변경 시점이 정해진다. */
const paused = (then: string) => `touch started; while [ ! -f go ]; do sleep 0.02; done; ${then}`;
async function duringRun(change: () => void): Promise<void> {
  const done = run();
  while (!existsSync(join(root, "started"))) await new Promise((r) => setTimeout(r, 10));
  change();
  writeFileSync(join(root, "go"), "");
  await done;
}

describe("inputs that change while a run node is running", () => {
  it("does not reuse a pass that read other content than its cache key says", async () => {
    put("broken");
    store.append({ type: "plan", graph: graph({ run: paused("grep -q fixed in.txt"), inputs: ["in.txt"] }) });
    await duringRun(() => put("fixed"));
    expect(node().status).toBe("succeeded");
    expect(node().summary).toMatch(/inputs changed while it ran \(in\.txt\)/);
    put("broken");
    await run();
    expect(node().status).toBe("failed");
  });

  it("notices a file that was changed and put back before the command ended", async () => {
    put("broken");
    store.append({ type: "plan", graph: graph({ run: paused("grep -q fixed in.txt; r=$?; printf broken > in.txt; exit $r"), inputs: ["in.txt"] }) });
    await duringRun(() => put("fixed"));
    expect(node().status).toBe("succeeded");
    await run();
    expect(node().status).toBe("failed");
  });

  it("notices files added to and removed from the inputs", async () => {
    put("x");
    store.append({ type: "plan", graph: graph({ run: paused("true"), inputs: ["*.txt"] }) });
    await duringRun(() => {
      rmSync(join(root, "in.txt"));
      writeFileSync(join(root, "new.txt"), "");
    });
    expect(node().summary).toMatch(/\(in\.txt, new\.txt\)/);
  });

  it("still caches when only the node's own outputs changed", async () => {
    put("x");
    store.append({ type: "plan", graph: graph({ run: "cp in.txt gen.txt", inputs: ["*.txt"], outputs: ["gen.txt"] }) });
    await run();
    expect(node().summary).not.toMatch(/inputs changed/);
    await run(); // gen.txt가 입력에 들어와 키가 한 번 바뀐다
    await run();
    expect(node().status).toBe("cached");
  });

  it("caches when nothing changed, and leaves the downstream output hash alone", async () => {
    put("x");
    store.append({ type: "plan", graph: graph({ run: "cat in.txt", inputs: ["in.txt"] }) });
    await run();
    const first = node().outputHash;
    utimesSync(join(root, "in.txt"), new Date(), new Date()); // 실행 사이의 touch는 상관없다
    await run();
    expect(node()).toMatchObject({ status: "cached", outputHash: first });
  });
});
