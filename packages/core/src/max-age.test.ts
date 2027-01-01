import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { planWarnings, validateGraph } from "./graph.js";
import { applyEdits } from "./graph-edits.js";
import { readKeyRecord } from "./key-record.js";
import { overAge } from "./max-age.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-age-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (file: string) => join(root, file);
const state = () => deriveState(store.events());
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
const why = (id: string) => explainNode(store, state(), id).now;
/** 이 노드의 에이전트가 시작한 횟수. */
const runs = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;
const again = async () => {
  store.append({ type: "reset" });
  await runWorker(store);
};
/** 이 노드의 결과를 며칠 전에 낸 것으로 바꾼다. */
const age = (id: string, days: number) => {
  const path = join(store.dir, "cache", `${state().nodes.get(id)!.key!}.json`);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), made: new Date(Date.now() - days * 86_400_000).toISOString() }));
};

// 조사는 news 파일의 내용을 report.md에 적는다. fail 파일이 있으면 마지막 단계가 실패한다.
const research: NodeSpec = { agent: "find the news", runner: "fake", outputs: ["report.md"], maxAge: "1d" };
const graph = (more: Partial<NodeSpec> = {}, nodes: GraphSpec["nodes"] = {}): GraphSpec => ({
  version: 1,
  runners: { fake: "cat > prompt; cat news > report.md; echo found", other: "echo found" },
  nodes: { research: { ...research, ...more }, send: { run: "test ! -f fail", needs: ["research"], inputs: [] }, ...nodes },
});
const start = async (g = graph()) => {
  writeFileSync(at("news"), "old news");
  store.append({ type: "plan", graph: g });
  await runWorker(store);
};

describe("maxAge", () => {
  it("looks again once the result is older, and runs the next node only if it found something else", async () => {
    await start();
    await again();
    expect(statuses()).toEqual({ research: "cached", send: "cached" });
    age("research", 3);
    expect(why("research")).toMatchObject({ upToDate: false, reasons: ["its result is 3 days old (maxAge: 1d)"] });
    await again();
    expect(statuses()).toEqual({ research: "succeeded", send: "cached" });
    expect(readKeyRecord(store, "research")!.reasons).toEqual(["its result is 3 days old (maxAge: 1d)"]);
    age("research", 3);
    writeFileSync(at("news"), "new news");
    await again();
    expect(statuses()).toEqual({ research: "succeeded", send: "succeeded" });
    // 새 결과는 다시 하루 동안 쓴다.
    await again();
    expect([statuses(), runs("research")]).toEqual([{ research: "cached", send: "cached" }, 3]);
  });

  it("looks again when the same graph is planned again, and keeps the result without maxAge", async () => {
    await start(graph({}, { lasting: { agent: "find the rules", runner: "other" } }));
    for (const id of ["research", "lasting"]) age(id, 30);
    store.append({ type: "plan", graph: graph({}, { lasting: { agent: "find the rules", runner: "other" } }) });
    await again();
    expect(statuses()).toEqual({ research: "succeeded", send: "cached", lasting: "cached" });
  });

  it("applies to results from before maxAge was added, also ones that do not say when they were made", async () => {
    await start(graph({ maxAge: undefined }));
    const path = join(store.dir, "cache", `${state().nodes.get("research")!.key!}.json`);
    const { made: _made, ...entry } = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify(entry));
    store.append({ type: "plan", graph: graph() });
    await again();
    expect(runs("research")).toBe(1);
    utimesSync(path, new Date(), new Date(Date.now() - 3 * 86_400_000));
    await again();
    expect(runs("research")).toBe(2);
  });

  it("does not look again while the run that uses the result is unfinished", async () => {
    writeFileSync(at("fail"), "");
    await start();
    expect(statuses()).toEqual({ research: "succeeded", send: "failed" });
    age("research", 3);
    await again();
    store.append({ type: "stop" });
    await again();
    store.append({ type: "plan", graph: graph() });
    await again();
    expect([statuses(), runs("research")]).toEqual([{ research: "cached", send: "failed" }, 1]);
    expect(readKeyRecord(store, "research")!.reasons).toContain("its result is 3 days old (maxAge: 1d), but the run that uses it has not finished yet");
    rmSync(at("fail"));
    await again();
    expect([statuses(), runs("research")]).toEqual([{ research: "cached", send: "succeeded" }, 1]);
    // 끝났으니 다음 실행은 새 실행이다.
    await again();
    expect(runs("research")).toBe(2);
  });

  it("looks again in a new run that stopped before it got to this node", async () => {
    await start(graph({ needs: ["gate"] }, { gate: { run: "test ! -f closed" } }));
    age("research", 3);
    writeFileSync(at("closed"), "");
    await again();
    expect(statuses()).toEqual({ gate: "failed", research: "blocked", send: "blocked" });
    rmSync(at("closed"));
    await again();
    expect(runs("research")).toBe(2);
  });

  it("does not look again when a node is added to a finished run or run again", async () => {
    await start(graph({ needs: ["gate"] }, { gate: { run: "echo open" } }));
    age("research", 3);
    applyEdits(store, [{ op: "add", id: "extra", node: { run: "echo more", needs: ["research"] } }, { op: "rerun", id: "gate" }]);
    await runWorker(store);
    expect([statuses(), runs("research")]).toEqual([{ gate: "succeeded", research: "cached", send: "cached", extra: "succeeded" }, 1]);
  });

  it("keeps the source of a list that is expanded during the run", async () => {
    const list: GraphSpec = {
      version: 1,
      runners: { fake: `echo x > report.md; echo '["a"]' > $MSHR_RESULT; echo found` },
      nodes: {
        list: { ...research, result: "a list" },
        "item-{item}": { run: "test ! -f fail", inputs: [], needs: ["list"], each: { from: "list" } },
      },
    };
    writeFileSync(at("fail"), "");
    await start(list);
    expect(statuses()).toEqual({ list: "succeeded", "item-a": "failed" });
    age("list", 3);
    rmSync(at("fail"));
    await again();
    expect([statuses(), runs("list")]).toEqual([{ list: "cached", "item-a": "succeeded" }, 1]);
  });

  it("hands the node to the host agent again", async () => {
    const hosted: GraphSpec = { version: 1, nodes: { research: { agent: "find the news", maxAge: "12h" } } };
    store.append({ type: "plan", graph: hosted });
    await again();
    const claim = claimNext(store)!;
    completeAgent(store, "research", { claim: claim.claim!, summary: "old news" });
    await again();
    expect(statuses()).toEqual({ research: "cached" });
    age("research", 1);
    await again();
    expect(statuses()).toEqual({ research: "ready" });
  });

  it("tells the agent which files the user edited when it looks again", async () => {
    await start();
    writeFileSync(at("report.md"), "my words");
    await again();
    expect([statuses(), runs("research")]).toEqual([{ research: "cached", send: "succeeded" }, 1]);
    age("research", 3);
    await again();
    expect(runs("research")).toBe(2);
    expect(readFileSync(at("prompt"), "utf8")).toContain("report.md");
  });

  it("takes minutes, hours and days, on agent nodes only", () => {
    const errors = (node: object) => validateGraph({ version: 1, nodes: { a: node } } as GraphSpec).map((e) => e.message);
    for (const maxAge of ["30m", "12h", "7d"]) expect(errors({ agent: "x", maxAge })).toEqual([]);
    for (const maxAge of [1, "1", "0d", "1w", "1.5h", "", null]) expect(errors({ agent: "x", maxAge })).toEqual([expect.stringContaining("like 30m, 12h or 7d")]);
    expect(errors({ run: "x", maxAge: "1d" })).toEqual(["`maxAge` only applies to agent nodes"]);
    const made = "2027-01-01T00:00:00Z";
    const after = (minutes: number, maxAge: string) => overAge({ maxAge }, made, Date.parse(made) + minutes * 60_000);
    expect([after(30, "30m"), after(31, "30m"), after(60 * 13, "12h"), after(60 * 24 * 7, "7d")]).toEqual([undefined, "its result is 31 minutes old (maxAge: 30m)", "its result is 13 hours old (maxAge: 12h)", undefined]);
  });

  it("is suggested for nodes that look things up on the web", () => {
    const hints = (node: NodeSpec) => planWarnings({ version: 1, nodes: { a: node } }).filter((w) => w.message.includes("maxAge")).map((w) => w.node);
    expect([hints({ agent: "look", web: true }), hints({ agent: "look", web: true, maxAge: "1d" }), hints({ agent: "think" })]).toEqual([["a"], [], []]);
  });
});
