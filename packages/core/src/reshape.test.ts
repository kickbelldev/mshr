import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { readCursor } from "./cursor.js";
import { explainNode } from "./explain.js";
import { runWorker } from "./engine.js";
import { expandTemplates, validateGraph } from "./graph.js";
import { buildMapData } from "./map.js";
import { patchGraph } from "./patch.js";
import { hasPendingReshape, hasPendingWork } from "./reshape.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import { pollWait, waitReason } from "./wait.js";
import { workerMain } from "./worker.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-reshape-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const plan = (graph: GraphSpec) => {
  const { graph: g, errors } = expandTemplates(graph);
  expect(errors).toEqual([]);
  expect(validateGraph(g)).toEqual([]);
  store.append({ type: "plan", graph: g });
};
const state = () => deriveState(store.events());
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
const run = () => runWorker(store, { pollMs: 20 });

describe("results", () => {
  it("re-evaluates changed JSON requirements and reuses matching results", async () => {
    const set = (result?: string) => plan({ version: 1, nodes: { a: { agent: "review", result } } });
    set();
    await run();
    completeAgent(store, "a", { claim: claimNext(store)!.claim!, summary: "reviewed" });
    set("findings");
    expect(explainNode(store, state(), "a").now.reasons).toContain("the required JSON result changed");
    await run();
    const token = claimNext(store)!.claim!;
    expect(() => completeAgent(store, "a", { claim: token })).toThrow(/must hand over a result/);
    completeAgent(store, "a", { claim: token, result: [] });
    set("findings");
    await run();
    expect(state().nodes.get("a")).toMatchObject({ status: "cached", result: [] });
    set("findings and impact");
    await run();
    expect(statuses().a).toBe("ready");
  });

  it("hands a run node's JSON result to the next node", async () => {
    plan({
      version: 1,
      nodes: {
        count: { run: `echo '{"n": 3}' > "$MSHR_RESULT"`, result: "{ n: number }" },
        use: { run: `node -e 'const u=require(process.env.MSHR_UPSTREAM); console.log("got", u.count.result.n)'`, needs: ["count"] },
      },
    });
    await run();
    expect(state().nodes.get("count")!.result).toEqual({ n: 3 });
    expect(state().nodes.get("use")!.summary).toContain("got 3");
  });

  it("fails a node that declares a result but writes none or writes bad JSON", async () => {
    plan({ version: 1, nodes: { none: { run: "true", result: "{ n }" }, bad: { run: `echo nope > "$MSHR_RESULT"` } } });
    await run();
    expect(statuses()).toEqual({ none: "failed", bad: "failed" });
    expect(state().nodes.get("none")!.summary).toMatch(/must write its result/);
    expect(state().nodes.get("bad")!.summary).toMatch(/not valid JSON/);
  });

  it("puts upstream results and the result instructions into a headless agent's prompt", async () => {
    plan({
      version: 1,
      runners: { cat: 'cat > /dev/null; echo \'["x"]\' > "$MSHR_RESULT"; echo DONE' },
      nodes: {
        pick: { run: `echo '{"tools": ["a", "b"]}' > "$MSHR_RESULT"`, result: "{ tools: string[] }" },
        rank: { agent: "rank them", runner: "cat", needs: ["pick"], result: "list of tool names, best first" },
      },
    });
    await run();
    const prompt = readFileSync(join(store.dir, "runs", "rank", "prompt.md"), "utf8");
    expect(prompt).toContain('"tools": [');
    expect(prompt).toMatch(/Write this as JSON to .*result\.json.*best first/);
    expect(state().nodes.get("rank")!.result).toEqual(["x"]);
  });

  it("requires a result from an interactive agent that declares one", async () => {
    plan({ version: 1, nodes: { a: { agent: "decide", result: "{ verdict }" } } });
    await run();
    const t = claimNext(store)!;
    expect(() => completeAgent(store, "a", { claim: t.claim!, summary: "ok" })).toThrow(/must hand over a result/);
    completeAgent(store, "a", { claim: t.claim!, summary: "ok", result: { verdict: "go" } });
    expect(state().nodes.get("a")!.result).toEqual({ verdict: "go" });
  });
});

describe("each.from: expanding from a result", () => {
  const graph = (): GraphSpec => ({
    version: 1,
    nodes: {
      list: { run: 'cat list.json > "$MSHR_RESULT"', inputs: ["list.json"], result: "{ items: { name }[] }" },
      "work-{name}": { run: "echo working on {name} {index}/{label}", inputs: [], each: { from: "list", path: "items" }, vars: { label: "L" } },
      join: { run: "echo joined", needs: ["work-{name}"] },
    },
  });

  it("makes one node per item, and the join waits for all of them", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "Alpha One" }, { name: "b" }] }));
    plan(graph());
    await run();
    const st = state();
    expect(Object.keys(st.graph!.nodes).sort()).toEqual(["join", "list", "work-alpha-one", "work-b"]);
    expect(st.graph!.nodes.join!.needs).toEqual(["work-alpha-one", "work-b"]);
    expect(st.nodes.get("work-alpha-one")!.summary).toContain("working on Alpha One 1/L");
    expect(statuses()).toMatchObject({ join: "succeeded", "work-b": "succeeded" });
  });

  it.each([["한글", "영어"], ["src/a.ts", "src-a.ts"]])("rejects colliding ids for %s and %s before starting any item", async (a, b) => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: a }, { name: b }] }));
    plan(graph());
    await run();
    expect(statuses()).toEqual({ list: "succeeded", "work-{name}": "failed", join: "blocked" });
    expect(state().nodes.get("work-{name}")!.summary).toMatch(/duplicate node id .*items 1 and 2/);
    expect(waitReason(state(), store.events(), 0, true)).toBe("failed");
  });

  it("expands after an optional check fails, but still requires the list", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "a" }] }));
    const g = graph();
    g.nodes.lint = { run: "exit 1", optional: true };
    g.nodes["work-{name}"]!.needs = ["lint"];
    plan(g);
    await run();
    expect(statuses()).toMatchObject({ lint: "failed", "work-a": "succeeded", join: "succeeded" });
    expect(waitReason(state(), store.events(), 0, true)).toBe("done");
  });

  it("re-expands when the list changes, keeping unchanged items cached", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "a" }, { name: "b" }] }));
    plan(graph());
    await run();
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "a" }, { name: "c" }] }));
    store.append({ type: "reset" });
    await run();
    const st = state();
    expect(Object.keys(st.graph!.nodes).sort()).toEqual(["join", "list", "work-a", "work-c"]);
    expect(st.graph!.nodes.join!.needs).toEqual(["work-a", "work-c"]);
    expect(st.nodes.get("work-a")!.status).toBe("cached");
    expect(st.nodes.get("work-c")!.status).toBe("succeeded");
    expect(st.nodes.get("join")!.status).toBe("succeeded");
  });

  it("holds the old items and the join until the list node has run again", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "a" }, { name: "b" }] }));
    const g = graph();
    g.nodes.list!.run = 'sleep 0.3; cat list.json > "$MSHR_RESULT"';
    plan(g);
    await run();
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "a" }] }));
    const mark = store.events().length;
    store.append({ type: "reset" });
    await run();
    const later = store.events().slice(mark);
    const at = (type: string, id: string) => later.findIndex((e) => e.type === type && (e as { id?: string }).id === id);
    expect(at("start", "work-b")).toBe(-1);
    expect(at("start", "join")).toBeGreaterThan(at("finish", "list"));
    expect(at("finish", "work-a")).toBeGreaterThan(at("finish", "list"));
    expect(state().graph!.nodes.join!.needs).toEqual(["work-a"]);
    expect(statuses().join).toBe("succeeded");
  });

  it("an empty list lets the join run, and a later non-empty list brings the work back", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [] }));
    plan(graph());
    await run();
    expect(state().graph!.nodes.join!.needs).toEqual([]);
    expect(statuses().join).toBe("succeeded");
    writeFileSync(join(root, "list.json"), JSON.stringify({ items: [{ name: "z" }] }));
    store.append({ type: "reset" });
    await run();
    expect(state().graph!.nodes.join!.needs).toEqual(["work-z"]);
    expect(statuses()).toMatchObject({ "work-z": "succeeded", join: "succeeded" });
  });

  it("fails the template when the result has no list there", async () => {
    writeFileSync(join(root, "list.json"), JSON.stringify({ nope: 1 }));
    plan(graph());
    await run();
    expect(statuses()["work-{name}"]).toBe("failed");
    expect(state().nodes.get("work-{name}")!.summary).toMatch(/list\.items expected a list/);
    expect(statuses().join).toBe("blocked");
  });
});

describe("each.from across two templates", () => {
  it("pairs instances item by item, whatever order the templates are written in", async () => {
    plan({
      version: 1,
      nodes: {
        "test-{item}": { run: "echo test {item}", needs: ["fix-{item}"], fixes: "fix-{item}", each: { from: "triage" } },
        "fix-{item}": { run: 'if [ {item} = slow ]; then sleep 0.6; fi; echo fixed {item}', each: { from: "triage" } },
        triage: { run: `echo '["fast", "slow"]' > "$MSHR_RESULT"`, result: "module names" },
        all: { run: "echo all", needs: ["test-{item}"] },
      },
    });
    await run();
    const st = state();
    expect(st.graph!.nodes["test-fast"]).toMatchObject({ needs: ["fix-fast"], fixes: ["fix-fast"] });
    expect(st.graph!.nodes.all!.needs).toEqual(["test-fast", "test-slow"]);
    expect(statuses()).toMatchObject({ "test-fast": "succeeded", "test-slow": "succeeded", all: "succeeded" });
    // 항목별로 이어진다: test-fast는 fix-slow를 기다리지 않는다.
    const t = (id: string, type: string) => Date.parse(store.events().find((e) => e.type === type && (e as { id?: string }).id === id)!.ts);
    expect(t("test-fast", "finish")).toBeLessThan(t("fix-slow", "finish"));
  });
});

describe("planner nodes", () => {
  it("only reuses a cached plan if its operations still apply or were already applied", async () => {
    const result = JSON.stringify({ ops: [{ op: "remove", id: "obsolete" }] });
    const planner = { run: `echo '${result}' > "$MSHR_RESULT"`, planner: true, inputs: [] };
    const release = { run: "echo released", needs: ["planner"] };
    plan({ version: 1, nodes: { planner, release, obsolete: { run: "echo old", needs: ["planner"] } } });
    await run();
    expect(state().graph!.nodes.obsolete).toBeUndefined();
    store.append({ type: "reset" });
    await run();
    expect(statuses().planner).toBe("cached");

    plan({ version: 1, nodes: { planner, release } });
    expect(explainNode(store, state(), "planner").now.upToDate).toBe(false);
    await run();
    expect(statuses()).toEqual({ planner: "failed", release: "blocked" });
    expect(explainNode(store, state(), "planner").last!.reasons.join(" ")).toContain("obsolete");
  });

  it("checks planner operations when an ordinary result becomes a plan", async () => {
    const node = { run: `echo '{}' > "$MSHR_RESULT"`, inputs: [], result: "a JSON object" };
    plan({ version: 1, nodes: { a: node } });
    await run();
    expect(statuses().a).toBe("succeeded");
    plan({ version: 1, nodes: { a: { ...node, planner: true } } });
    await run();
    expect(statuses().a).toBe("failed");
  });

  it("still requires planner operations with an empty result description", async () => {
    plan({ version: 1, nodes: { a: { run: "true", planner: true, result: "" } } });
    await run();
    expect(state().nodes.get("a")).toMatchObject({ status: "failed", summary: expect.stringContaining("planner ops") });
  });

  it("applies the planner's ops to the graph below it", async () => {
    const ops = { ops: [{ op: "add", id: "extra", node: { run: "echo extra ran", needs: ["planner"] } }] };
    plan({ version: 1, nodes: { planner: { run: `echo '${JSON.stringify(ops)}' > "$MSHR_RESULT"`, planner: true } } });
    await run();
    expect(statuses()).toEqual({ planner: "succeeded", extra: "succeeded" });
    expect(state().nodes.get("extra")!.summary).toContain("extra ran");
  });

  it("fails a planner that tries to change itself or what came before it", async () => {
    const ops = { ops: [{ op: "remove", id: "first" }] };
    plan({ version: 1, nodes: { first: { run: "true" }, planner: { run: `echo '${JSON.stringify(ops)}' > "$MSHR_RESULT"`, planner: true, needs: ["first"] } } });
    await run();
    expect(statuses().planner).toBe("failed");
    expect(state().nodes.get("planner")!.summary).toMatch(/cannot change itself or the nodes before it/);
  });
});

describe("when and optional", () => {
  it("skips a branch whose condition is false, and skips what only waits on it", async () => {
    plan({
      version: 1,
      nodes: {
        judge: { run: `echo '{"verdict": "ok"}' > "$MSHR_RESULT"`, result: "{ verdict }" },
        fix: { run: "echo fixing", needs: ["judge"], when: { from: "judge", path: "verdict", equals: "needs-work" } },
        recheck: { run: "echo recheck", needs: ["fix"] },
        publish: { run: "echo publish", needs: ["judge", "fix"] },
      },
    });
    await run();
    expect(statuses()).toEqual({ judge: "succeeded", fix: "skipped", recheck: "skipped", publish: "succeeded" });
    expect(state().nodes.get("fix")!.summary).toMatch(/judge\.verdict == "needs-work" was false \(value: "ok"\)/);
  });

  it("does not block on an optional node that fails", async () => {
    plan({ version: 1, nodes: { lint: { run: "exit 1", optional: true }, build: { run: "echo built", needs: ["lint"] } } });
    await run();
    expect(statuses()).toEqual({ lint: "failed", build: "succeeded" });
  });

  it("rejects a when that does not read a needed node's result", () => {
    expect(validateGraph({ version: 1, nodes: { a: { run: "true", result: "x" }, b: { run: "true", when: { from: "a" } } } })[0]!.message).toMatch(/must be in needs/);
  });
});

describe("the triage pattern from the skill", () => {
  it("fans out from a triage agent that reads a failing run's full output", async () => {
    // triage 러너: 프롬프트에서 tests의 출력 파일을 찾아 실패 줄을 목록으로 낸다.
    const triage = `p=$(grep -o '/[^ ]*/runs/tests/log' "$MSHR_PROMPT_FILE" | head -1); ` +
      `grep -o 'FAIL [a-z/.]*' "$p" | sed 's/FAIL //' | node -e 'const l=require("fs").readFileSync(0,"utf8").trim().split("\\n"); require("fs").writeFileSync(process.env.MSHR_RESULT, JSON.stringify(l.map(f=>({file:f}))))'; echo DONE`;
    plan({
      version: 1,
      runners: { triage, fixer: "cat > /dev/null; echo DONE" },
      nodes: {
        tests: { run: "for i in 1 2 3 4 5 6 7 8 9; do echo noise $i; done; echo FAIL src/a.js; echo FAIL src/b.js; exit 1", optional: true },
        triage: { agent: "group the failures by file", runner: "triage", needs: ["tests"], result: '[{ "file": "..." }]' },
        "fix-{file}": { agent: "fix {file}", runner: "fixer", each: { from: "triage" } },
        "check-{file}": { run: "echo checked {file}", needs: ["fix-{file}"], fixes: "fix-{file}", each: { from: "triage" } },
        all: { run: "echo all", needs: ["check-{file}"] },
      },
    });
    await run();
    const prompt = readFileSync(join(store.dir, "runs", "triage", "prompt.md"), "utf8");
    expect(prompt).toMatch(/Full output \(the summary above is cut\): \/.*runs\/tests\/log/);
    expect(statuses()).toMatchObject({ tests: "failed", triage: "succeeded", "fix-src-a-js": "succeeded", "check-src-b-js": "succeeded", all: "succeeded" });
    expect(state().nodes.get("check-src-a-js")!.summary).toContain("checked src/a.js");
  });
});

describe("pending reshapes and runnable work", () => {
  const main = (onTick?: () => void) => workerMain(store, { pollMs: 20, onTick });
  /** 워커가 같은 일을 끝없이 반복하면 테스트를 멈춘다. */
  const spinGuard = () => {
    let ticks = 0;
    const tick = () => {
      if (++ticks > 50) throw new Error("worker kept looping");
    };
    return { tick, count: () => ticks };
  };
  const failures = () => store.events().filter((e) => e.type === "reshape-failed");
  const waitLater = () => pollWait(store, store.events().length, Date.now() + 60_000);
  const listGraph = (): GraphSpec => ({
    version: 1,
    nodes: {
      list: { run: 'cat list.json > "$MSHR_RESULT"', inputs: ["list.json"], result: "{ items: { name }[] }" },
      "work-{name}": { run: "echo working on {name}", inputs: [], each: { from: "list", path: "items" } },
      join: { run: "echo joined", needs: ["work-{name}"] },
    },
  });
  const writeList = (...names: string[]) => writeFileSync(join(root, "list.json"), JSON.stringify({ items: names.map((name) => ({ name })) }));

  it("keeps a finished planner's unapplied ops as pending work until the worker applies them", async () => {
    const ops = { ops: [{ op: "add", id: "extra", node: { run: "echo extra ran", needs: ["plan_node"] } }] };
    plan({ version: 1, nodes: { plan_node: { agent: "plan the rest", planner: true } } });
    await run();
    completeAgent(store, "plan_node", { claim: claimNext(store)!.claim!, result: ops });

    const st = state();
    expect(hasPendingReshape(st)).toBe(true);
    expect(waitReason(st, store.events(), 0, false)).not.toBe("done");
    expect(waitLater()).toBeNull();
    expect(buildMapData(store.events())!.pace).toBe("fast");

    await main();
    expect(statuses()).toEqual({ plan_node: "succeeded", extra: "succeeded" });
    expect(waitReason(state(), store.events(), 0, false)).toBe("done");
    expect(buildMapData(store.events())!.pace).toBe("stop");
  });

  it("keeps an unexpanded each.from list as pending work until the worker expands it", async () => {
    plan({
      version: 1,
      nodes: {
        list: { agent: "list the items", result: "names" },
        "work-{item}": { run: "echo working on {item}", each: { from: "list" } },
      },
    });
    await run();
    completeAgent(store, "list", { claim: claimNext(store)!.claim!, result: ["a"] });

    const st = state();
    expect(hasPendingReshape(st)).toBe(true);
    expect(waitReason(st, store.events(), 0, false)).not.toBe("done");
    expect(waitLater()).toBeNull();
    expect(buildMapData(store.events())!.pace).toBe("fast");

    await main();
    expect(statuses()).toEqual({ list: "succeeded", "work-a": "succeeded" });
    expect(waitReason(state(), store.events(), 0, false)).toBe("done");
    expect(buildMapData(store.events())!.pace).toBe("stop");
  });

  it("records a failed re-expansion once, keeps it across workers, and retries after the graph changes", async () => {
    writeList("a");
    plan(listGraph());
    await main();
    patchGraph(store, [{ op: "add", id: "work-b", node: { run: "echo manual b" } }]);
    writeList("a", "b");
    store.append({ type: "reset" });

    const guard = spinGuard();
    await main(guard.tick);
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatchObject({ reason: expect.stringContaining("would overwrite an existing node") });
    expect(hasPendingReshape(state())).toBe(false);
    expect(state().failedReshapes.size).toBe(1);
    expect(waitReason(state(), store.events(), 0, true)).toBe("failed");
    expect(pollWait(store, 0, Date.now() + 60_000)?.reason).toBe("failed");
    expect(waitLater()?.reason).toBe("idle");
    expect(buildMapData(store.events())!.pace).toBe("stop");

    // 새 워커도 기록된 실패를 다시 시도하지 않는다.
    await main(spinGuard().tick);
    expect(failures()).toHaveLength(1);
    expect(state().failedReshapes.size).toBe(1);

    // 충돌을 치우면 다시 펼친다.
    patchGraph(store, [{ op: "remove", id: "work-b" }]);
    expect(state().failedReshapes.size).toBe(0);
    expect(hasPendingReshape(state())).toBe(true);
    await main(spinGuard().tick);
    expect(statuses()).toMatchObject({ "work-a": "cached", "work-b": "succeeded", join: "succeeded" });
    expect(state().graph!.nodes.join!.needs).toEqual(["work-a", "work-b"]);
    expect(waitReason(state(), store.events(), 0, true)).toBe("done");
    expect(failures()).toHaveLength(1);
  });

  it("records a planner failure when completed ops become invalid before application", async () => {
    const ops = {
      ops: [
        { op: "rewire", id: "old", needs: ["plan_node"] },
        { op: "add", id: "extra", node: { run: "echo added", needs: ["plan_node"] } },
      ],
    };
    plan({
      version: 1,
      nodes: {
        first: { run: "true" },
        plan_node: { agent: "plan", planner: true, needs: ["first"] },
        old: { run: "true", needs: ["first"] },
      },
    });
    await main();
    completeAgent(store, "plan_node", { claim: claimNext(store)!.claim!, result: ops });
    patchGraph(store, [{ op: "remove", id: "old" }]);

    const mark = store.events().length;
    await main(spinGuard().tick);
    expect(failures()).toHaveLength(1);
    expect(state().failedReshapes.size).toBe(1);
    expect(state().graph!.nodes.extra).toBeUndefined();
    expect(pollWait(store, mark, Date.now() + 60_000)?.reason).toBe("failed");
    expect(waitLater()?.reason).toBe("idle");
    expect(buildMapData(store.events())!.pace).toBe("stop");

    await main(spinGuard().tick);
    expect(failures()).toHaveLength(1);
  });

  it("still fails the template when its first expansion cannot be applied", async () => {
    writeList("a");
    const g = listGraph();
    g.nodes["work-a"] = { run: "echo already here" };
    plan(g);
    await main(spinGuard().tick);
    expect(state().nodes.get("work-{name}")).toMatchObject({ status: "failed", summary: expect.stringContaining("could not expand") });
    expect(failures()).toHaveLength(0);
  });

  it("stops after recording the budget once while a headless node waits on it", async () => {
    plan({
      version: 1,
      budget: { agentRuns: 1 },
      runners: { cat: "cat > /dev/null; echo DONE" },
      nodes: { a: { agent: "first", runner: "cat" }, b: { agent: "second", runner: "cat", needs: ["a"] } },
    });
    const guard = spinGuard();
    await main(guard.tick);
    expect(store.events().filter((e) => e.type === "budget")).toHaveLength(1);
    expect(statuses()).toEqual({ a: "succeeded", b: "pending" });
    expect(hasPendingWork(state(), store.events(), store)).toBe(false);
    expect(waitLater()?.reason).toBe("idle");
  });

  it("still notifies wait of a reshape failure even if an unrelated requeue advances rev", async () => {
    writeList("a");
    plan({
      version: 1,
      nodes: {
        list: { run: 'cat list.json > "$MSHR_RESULT"', inputs: ["list.json"], result: "{ items: { name }[] }" },
        "work-{name}": { run: "echo working on {name}", inputs: [], each: { from: "list", path: "items" } },
        other: { agent: "other task" },
      },
    });
    await main();
    completeAgent(store, "other", { claim: claimNext(store)!.claim!, summary: "ok" });
    patchGraph(store, [{ op: "add", id: "work-b", node: { run: "echo manual b" } }]);
    writeList("a", "b");
    const mark = store.events().length;
    store.append({ type: "reset" });
    await main(spinGuard().tick);

    // 다른 노드 requeue로 rev가 올라도, 아직 읽지 않은 reshape-failed를 첫 wait에서 그대로 알린다.
    store.append({ type: "requeue", ids: ["other"] });
    await main();
    completeAgent(store, "other", { claim: claimNext(store)!.claim!, summary: "ok2" });
    expect(state().failedReshapes.size).toBe(1);
    expect(pollWait(store, mark, Date.now() + 60_000)?.reason).toBe("failed");
    expect(waitLater()?.reason).toBe("idle");
  });

  it("records a failed re-expansion when each.from stops returning a list and recovers once fixed", async () => {
    writeList("a");
    plan(listGraph());
    await main();

    const mark = store.events().length;
    writeFileSync(join(root, "list.json"), JSON.stringify({ nope: 1 }));
    store.append({ type: "reset" });
    await main(spinGuard().tick);

    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatchObject({ reason: expect.stringContaining("expected a list") });
    expect(state().failedReshapes.size).toBe(1);
    expect(hasPendingReshape(state())).toBe(false);
    expect(pollWait(store, mark, Date.now() + 60_000)?.reason).toBe("failed");
    expect(waitLater()?.reason).toBe("idle");
    expect(buildMapData(store.events())!.pace).toBe("stop");

    await main(spinGuard().tick);
    expect(failures()).toHaveLength(1);

    writeList("a", "b");
    store.append({ type: "reset" });
    await main(spinGuard().tick);
    expect(statuses()).toMatchObject({ "work-a": "cached", "work-b": "succeeded", join: "succeeded" });
    expect(waitReason(state(), store.events(), 0, true)).toBe("done");
  });

  it("preserves an unread reshape failure across an intervening agent wait until the lead finishes it", async () => {
    writeList("a");
    plan({
      version: 1,
      nodes: {
        list: { run: 'cat list.json > "$MSHR_RESULT"', inputs: ["list.json"], result: "{ items: { name }[] }" },
        "work-{name}": { run: "echo working on {name}", inputs: [], each: { from: "list", path: "items" } },
        other: { agent: "other lead task", needs: ["list"] },
      },
    });
    await main();
    completeAgent(store, "other", { claim: claimNext(store)!.claim!, summary: "ok" });

    writeFileSync(join(root, "list.json"), "42");
    store.append({ type: "reset" });
    await main(spinGuard().tick);
    expect(failures()).toHaveLength(1);
    expect(state().nodes.get("other")?.status).toBe("ready");

    const first = pollWait(store, readCursor(store), Date.now() + 60_000);
    expect(first?.reason).toBe("agent");

    completeAgent(store, "other", { claim: claimNext(store)!.claim!, summary: "ok2" });
    expect(pollWait(store, readCursor(store), Date.now() + 60_000)?.reason).toBe("failed");
    expect(pollWait(store, readCursor(store), Date.now() + 60_000)?.reason).toBe("idle");
  });

  it("still evaluates a when-skipped headless node after budget is reached, even in a pre-release race", async () => {
    const runners = { cat: "cat > /dev/null; echo DONE" };
    plan({
      version: 1,
      budget: { agentRuns: 1 },
      runners,
      nodes: {
        a: { agent: "uses budget", runner: "cat" },
        b: { agent: "blocked by budget", runner: "cat", needs: ["a"] },
        gate: { agent: "decide", result: "{ go }" },
        skip_node: { agent: "skipped headless", runner: "cat", needs: ["gate"], when: { from: "gate", path: "go", equals: true } },
      },
    });
    let raced = false;
    const guard = spinGuard();
    await main(() => {
      guard.tick();
      if (raced) return;
      if (state().nodes.get("gate")?.status !== "ready") return;
      if (!store.events().some((e) => e.type === "budget")) return;
      raced = true;
      completeAgent(store, "gate", { claim: claimNext(store)!.claim!, summary: "gate ok", result: { go: false } });
    });
    expect(raced).toBe(true);
    expect(statuses()).toEqual({ a: "succeeded", b: "pending", gate: "succeeded", skip_node: "skipped" });
    expect(hasPendingWork(state(), store.events(), store)).toBe(false);
    expect(waitLater()?.reason).toBe("idle");
  });

  it("still evaluates a cached headless node after budget is reached, even in a pre-release race", async () => {
    const runners = { cat: "cat > /dev/null; echo DONE" };
    // Git 저장소가 아니므로 산출물을 선언해야 다시 끝낸 gate의 출력이 같다고 볼 수 있다.
    writeFileSync(join(store.root, "gate.txt"), "ok");
    // 먼저 hit_node의 캐시를 채운다.
    plan({
      version: 1,
      runners,
      nodes: {
        gate: { agent: "warmup decide", result: "{ go }", outputs: ["gate.txt"] },
        hit_node: { agent: "cached job", runner: "cat", needs: ["gate"] },
      },
    });
    await main();
    completeAgent(store, "gate", { claim: claimNext(store)!.claim!, summary: "gate ok", result: { go: false } });
    await main();
    expect(statuses().hit_node).toBe("succeeded");

    // hit_node가 유일한 실행 가능 무료 노드일 때도 budget 이후 워커 재진입이 캐시 적중을 처리한다.
    plan({
      version: 1,
      budget: { agentRuns: 1 },
      runners,
      nodes: {
        a: { agent: "uses budget", runner: "cat" },
        b: { agent: "blocked by budget", runner: "cat", needs: ["a"] },
        gate: { agent: "decide", result: "{ go }", outputs: ["gate.txt"] },
        hit_node: { agent: "cached job", runner: "cat", needs: ["gate"] },
      },
    });
    let raced = false;
    const guard = spinGuard();
    await main(() => {
      guard.tick();
      if (raced) return;
      if (state().nodes.get("gate")?.status !== "ready") return;
      if (!store.events().some((e) => e.type === "budget")) return;
      raced = true;
      completeAgent(store, "gate", { claim: claimNext(store)!.claim!, summary: "gate ok", result: { go: false } });
    });
    expect(raced).toBe(true);
    expect(statuses()).toEqual({ a: "succeeded", b: "pending", gate: "succeeded", hit_node: "cached" });
    expect(hasPendingWork(state(), store.events(), store)).toBe(false);
    expect(waitLater()?.reason).toBe("idle");
  });

  it("goes around again when msh done lands just before the worker lets go", async () => {
    const ops = { ops: [{ op: "add", id: "extra", node: { run: "echo raced", needs: ["plan_node"] } }] };
    plan({ version: 1, nodes: { plan_node: { agent: "plan the rest", planner: true } } });
    let seenReady = false;
    const guard = spinGuard();
    await main(() => {
      guard.tick();
      if (state().nodes.get("plan_node")?.status !== "ready") return;
      // 처음 ready를 본 것은 runWorker 안이다. 두 번째는 runWorker가 돌아온 뒤, 잠금을 놓기 직전이다.
      if (!seenReady) {
        seenReady = true;
        return;
      }
      completeAgent(store, "plan_node", { claim: claimNext(store)!.claim!, result: ops });
    });
    expect(statuses()).toEqual({ plan_node: "succeeded", extra: "succeeded" });
    expect(state().nodes.get("extra")!.summary).toContain("raced");
  });
});
