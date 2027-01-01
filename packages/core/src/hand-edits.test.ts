import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent, describeTask } from "./agent.js";
import { answerApproval } from "./approval.js";
import { diagnoseGraph } from "./doctor.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { readKeyRecord } from "./key-record.js";
import { patchGraph } from "./patch.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-edits-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (file: string) => join(root, file);
const read = (file: string) => readFileSync(at(file), "utf8").trim();
const put = (file: string, text: string) => writeFileSync(at(file), `${text}\n`);
const state = () => deriveState(store.events());
const node = (id: string) => state().nodes.get(id)!;
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
/** 파일에 대한 경고만. 계획을 어떻게 짰는지에 대한 안내(plan)는 여기서 보지 않는다. */
const fileWarnings = () => diagnoseGraph(store)!.warnings.filter((w) => w.code !== "plan");
const why = (id: string) => explainNode(store, state(), id).now;
/** 이 노드의 에이전트가 시작한 횟수. */
const runs = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;
const again = async () => {
  store.append({ type: "reset" });
  await runWorker(store);
};
const prompt = () => read("prompt");

// 에이전트는 늘 article.md를 처음부터 다시 쓴다. fail 파일이 있으면 반쯤 쓰고 실패한다.
const writer = 'cat > prompt; if [ -f fail ]; then echo half > article.md; exit 1; fi; echo "draft $(cat brief.md)" > article.md; echo notes > notes.md; echo DONE';
const write: NodeSpec = { agent: "write article.md and notes.md", runner: "fake", inputs: ["brief.md"], outputs: ["article.md", "notes.md"] };
const graph = (nodes: GraphSpec["nodes"] = {}): GraphSpec => ({
  version: 1,
  runners: { fake: writer },
  nodes: { write, publish: { run: "cat article.md", needs: ["write"], inputs: [] }, ...nodes },
});
const start = async (g = graph()) => {
  put("brief.md", "one");
  store.append({ type: "plan", graph: g });
  await runWorker(store);
};

describe("files an agent node made, edited afterwards", () => {
  it("keeps the edits, runs the nodes after it once, and then uses the cache", async () => {
    await start();
    put("article.md", "my words");
    await again();
    expect(read("article.md")).toBe("my words");
    expect(runs("write")).toBe(1);
    expect(statuses()).toEqual({ write: "cached", publish: "succeeded" });
    expect(node("publish").summary).toContain("my words");
    expect(node("write").summary).toMatch(/Edited after this step finished.*: article\.md$/);
    expect(readKeyRecord(store, "write")!.reasons.join(" ")).toMatch(/edits are kept/);

    await again();
    expect(statuses()).toEqual({ write: "cached", publish: "cached" });

    // 원래대로 되돌리면 처음 결과를 그대로 쓴다.
    put("article.md", "draft one");
    await again();
    expect(statuses()).toEqual({ write: "cached", publish: "cached" });
    expect(node("write").summary).not.toMatch(/Edited/);
  });

  it("keeps them across a new plan of the same graph", async () => {
    await start();
    put("article.md", "my words");
    store.append({ type: "plan", graph: graph() });
    await runWorker(store);
    expect(read("article.md")).toBe("my words");
    expect(runs("write")).toBe(1);
  });

  it("says so in msh why and msh doctor before and after the run", async () => {
    await start();
    put("article.md", "my words");
    expect(why("write")).toMatchObject({ upToDate: true, reasons: [expect.stringMatching(/article\.md.*edits are kept/)] });
    expect(why("publish")).toMatchObject({ upToDate: false, reasons: ["write's files were edited after it finished"] });
    expect(fileWarnings()).toMatchObject([{ code: "output-drift", node: "write", message: expect.stringMatching(/keeps the edits/) }]);
    await again();
    expect(why("write").upToDate).toBe(true);
    expect(why("publish").upToDate).toBe(true);
    expect(fileWarnings()).toEqual([]);
  });

  it("asks the user again when the approved files were edited", async () => {
    await start(graph({ ok: { approve: "publish it?", needs: ["write"] } }));
    const ask = state().asks.get("ok")!.id;
    store.append({ type: "finish", id: "ok", status: "succeeded", key: node("ok").key, outputHash: "yes", summary: "yes", ask });
    put("article.md", "my words");
    expect(why("ok").upToDate).toBe(false);
    await again();
    expect(node("ok").status).toBe("ready");
    expect(state().asks.get("ok")!.id).not.toBe(ask);
  });

  it("asks again about the edited files while the user is deciding, and keeps them", async () => {
    await start(graph({ check: { run: "cat article.md", needs: ["write"], inputs: ["article.md"] }, ok: { approve: "publish it?", needs: ["check"] } }));
    const answer = () => answerApproval(store, "ok", { ask: state().asks.get("ok")!.id, approved: true, text: "yes" });
    put("article.md", "my words");
    expect(answer()).toMatchObject({ reasked: true, changed: ["article.md (modified)"], rechecks: ["check"] });
    await runWorker(store);
    expect(node("check").summary).toContain("my words");
    expect(answer().reasked).toBe(false);
    await runWorker(store);
    expect(node("ok").status).toBe("succeeded");
    await again();
    // 고친 내용을 이미 보고 승인했으므로 다시 묻지 않는다.
    expect(statuses()).toMatchObject({ write: "cached", check: "cached", ok: "cached" });
    expect(read("article.md")).toBe("my words");
    expect(runs("write")).toBe(1);
  });

  it("keeps edits of a result cached by a version that did not list the files", async () => {
    await start();
    const dir = join(store.dir, "cache");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const { files: _files, ...old } = JSON.parse(readFileSync(join(dir, f), "utf8"));
      writeFileSync(join(dir, f), JSON.stringify(old));
    }
    put("article.md", "my words");
    await again();
    expect(read("article.md")).toBe("my words");
    expect(runs("write")).toBe(1);
  });
});

describe("files that are not a finished result with edits", () => {
  it("runs again when a file it made is gone, and tells the agent what was edited", async () => {
    await start();
    put("article.md", "my words");
    rmSync(at("notes.md"));
    await again();
    expect(runs("write")).toBe(2);
    expect(existsSync(at("notes.md"))).toBe(true);
    expect(prompt()).toMatch(/edited article\.md after you last finished/);
  });

  it("does not take what a failed attempt left behind for an edit", async () => {
    await start();
    put("fail", "");
    patchGraph(store, [{ op: "rerun", id: "write" }]);
    await runWorker(store);
    expect(node("write").status).toBe("failed");
    expect(read("article.md")).toBe("half");
    rmSync(at("fail"));
    await again();
    expect(read("article.md")).toBe("draft one");
    expect(statuses()).toEqual({ write: "succeeded", publish: "cached" });
  });

  it("does not take the result of a later run for an edit of an earlier one", async () => {
    await start();
    put("brief.md", "two");
    await again();
    put("brief.md", "one");
    await again();
    expect(runs("write")).toBe(3);
    expect(read("article.md")).toBe("draft one");
  });

  it("still rebuilds the edited output of a command", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { build: { run: "echo built > out.txt", inputs: [], outputs: ["out.txt"] } } } });
    await runWorker(store);
    put("out.txt", "touched");
    await again();
    expect(read("out.txt")).toBe("built");
  });
});

describe("an agent that runs again for another reason", () => {
  it("is told which files were edited, also on the retry after a failure", async () => {
    await start();
    expect(prompt()).not.toMatch(/edited/);
    put("article.md", "my words");
    put("brief.md", "two");
    put("fail", "");
    await again();
    expect(prompt()).toMatch(/edited article\.md after you last finished/);
    expect(node("write").status).toBe("failed");
    rmSync(at("fail"));
    await again();
    expect(prompt()).toMatch(/edited article\.md after you last finished/);
    expect(node("write").status).toBe("succeeded");

    put("brief.md", "three");
    await again();
    expect(prompt()).not.toMatch(/edited/);
  });

  it("is told when the work is handed over instead of run by msh", async () => {
    const { runner: _runner, ...hosted } = write;
    const finish = () => {
      const t = claimNext(store)!;
      put("article.md", "draft");
      put("notes.md", "notes");
      completeAgent(store, "write", { claim: t.claim!, summary: "wrote it" });
      return t;
    };
    await start(graph({ write: hosted }));
    expect(finish().edited).toBeUndefined();
    await runWorker(store);

    put("article.md", "my words");
    await again();
    expect(statuses()).toEqual({ write: "cached", publish: "succeeded" });

    patchGraph(store, [{ op: "rerun", id: "write", note: "shorter" }]);
    await runWorker(store);
    expect(describeTask(state(), "write", store)!.edited).toEqual(["article.md"]);
    expect(finish().edited).toEqual(["article.md"]);
  });
});
