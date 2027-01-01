import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { answerApproval, pendingApprovals } from "./approval.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { preparePlan, validateGraph } from "./graph.js";
import { readKeyRecord } from "./key-record.js";
import { buildMapData } from "./map.js";
import { patchGraph } from "./patch.js";
import { resumeGraph } from "./resume.js";
import { readCursor } from "./cursor.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";
import { pollWait, waitReason } from "./wait.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-approval-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const plan = (nodes: Record<string, NodeSpec>) => {
  const graph: GraphSpec = { version: 1, nodes };
  expect(validateGraph(graph)).toEqual([]);
  store.append({ type: "plan", graph });
};
const state = () => deriveState(store.events());
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
const run = () => runWorker(store, { pollMs: 20 });
const finish = (id: string, summary = "done") => completeAgent(store, id, { claim: claimNext(store, { only: id })!.claim!, summary });
const asked = () => pendingApprovals(state())[0]!;
const answer = (approved = true, text = "yes") => answerApproval(store, asked().id, { ask: asked().ask, approved, text });
const wait = () => pollWait(store, 0, 0)?.reason;

const release = {
  work: { agent: "change the code" },
  ok: { approve: "Merge this?", needs: ["work"] },
  merge: { run: "echo merged >> merged.txt", needs: ["ok"], inputs: [] },
} satisfies Record<string, NodeSpec>;

async function approved() {
  plan(release);
  await run();
  finish("work");
  await run();
  answer();
  await run();
  expect(statuses()).toEqual({ work: "succeeded", ok: "succeeded", merge: "succeeded" });
}

describe("approval nodes", () => {
  it("holds later nodes until the user answers, and passes the answer on", async () => {
    plan({ ...release, merge: { agent: "merge it", needs: ["ok"] } });
    await run();
    finish("work");
    await run();
    expect(statuses()).toEqual({ work: "succeeded", ok: "ready", merge: "pending" });
    expect(claimNext(store)).toBeNull();
    expect(claimNext(store, { only: "ok" })).toBeNull();
    answer(true, "yes, squash it");
    await run();
    expect(claimNext(store, { only: "merge" })!.upstream).toMatchObject([{ id: "ok", status: "succeeded", summary: "yes, squash it" }]);
  });

  it("asks again after the work ran again with the same summary, and runs the merge again after the same answer", async () => {
    await approved();
    const first = state().nodes.get("ok")!.outputHash;
    patchGraph(store, [{ op: "rerun", id: "work" }]);
    await run();
    finish("work");
    await run();
    expect(statuses()).toEqual({ work: "succeeded", ok: "ready", merge: "pending" });
    answer();
    await run();
    expect(state().nodes.get("ok")!.outputHash).not.toBe(first);
    expect(statuses().merge).toBe("succeeded");
  });

  it("asks again when only a distant ancestor ran again and everything between came from the cache", async () => {
    plan({
      work: { agent: "change the code", outputs: ["out"] },
      check: { run: "echo pass", needs: ["work"], inputs: [] },
      ok: { approve: "Merge this?", needs: ["check"] },
    });
    writeFileSync(join(root, "out"), "same");
    await run();
    finish("work");
    await run();
    answer();
    patchGraph(store, [{ op: "rerun", id: "work" }]);
    await run();
    finish("work");
    await run();
    expect(statuses()).toEqual({ work: "succeeded", check: "cached", ok: "ready" });
  });

  it("asks again when an upstream went back to an earlier cached result", async () => {
    plan({ check: { run: "cat src", inputs: ["src"] }, ok: { approve: "Ship it?", needs: ["check"] } });
    writeFileSync(join(root, "src"), "a");
    await run();
    writeFileSync(join(root, "src"), "b");
    store.append({ type: "reset" });
    await run();
    answer();
    writeFileSync(join(root, "src"), "a");
    store.append({ type: "reset" });
    await run();
    expect(statuses()).toEqual({ check: "cached", ok: "ready" });
  });

  it("keeps the approval, or the open question, when msh run only finds cached results before it", async () => {
    plan(release);
    await run();
    finish("work");
    await run();
    const { ask } = asked();
    store.append({ type: "reset" });
    await run();
    expect(asked().ask).toBe(ask);
    answer();
    expect(explainNode(store, state(), "ok").now.upToDate).toBe(true);
    store.append({ type: "reset" });
    await run();
    expect(statuses()).toEqual({ work: "cached", ok: "cached", merge: "succeeded" });
  });

  describe("commands without inputs after an approval", () => {
    const ran = (file: string) => existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8").trim().split("\n").length : 0;
    const again = async () => {
      store.append({ type: "reset" });
      await run();
    };
    const ship = {
      build: { run: "echo built", inputs: [] },
      ok: { approve: "Deploy?", needs: ["build"] },
      deploy: { run: "echo x >> deploy", needs: ["ok"] },
      // deploy와 tag는 출력이 늘 같다: 다시 승인한 것을 출력만으로는 알 수 없다.
      tag: { run: "echo x >> tag", needs: ["deploy"] },
    } satisfies Record<string, NodeSpec>;

    it("run once per approval, however often msh run is called or other nodes are added", async () => {
      plan(ship);
      await run();
      answer();
      await run();
      await again();
      expect(statuses()).toEqual({ build: "cached", ok: "cached", deploy: "cached", tag: "cached" });
      expect(readKeyRecord(store, "tag")!.reasons).toEqual(["it already succeeded under the current approval"]);
      expect(explainNode(store, state(), "deploy").now.upToDate).toBe(true);
      patchGraph(store, [{ op: "add", id: "side", node: { run: "true" } }]);
      await again();
      expect([ran("deploy"), ran("tag")]).toEqual([1, 1]);

      patchGraph(store, [{ op: "rerun", id: "build" }]);
      await run();
      expect([ran("deploy"), ran("tag")]).toEqual([1, 1]);
      answer();
      await run();
      expect([ran("deploy"), ran("tag")]).toEqual([2, 2]);
      expect(readKeyRecord(store, "tag")!.reasons).toEqual(["ok was approved again"]);
    });

    it("still run again after a failure or msh rerun", async () => {
      plan({ ...ship, deploy: { run: "echo x >> deploy; test -e ready", needs: ["ok"] } });
      await run();
      answer();
      await run();
      expect(statuses()).toMatchObject({ deploy: "failed", tag: "blocked" });
      writeFileSync(join(root, "ready"), "");
      await again();
      expect(statuses()).toMatchObject({ ok: "cached", deploy: "succeeded", tag: "succeeded" });
      patchGraph(store, [{ op: "rerun", id: "deploy" }]);
      await run();
      expect(ran("deploy")).toBe(3);
    });

    it("keep running every time when an agent works in between, or the approval was skipped", async () => {
      plan({
        ok: { approve: "Follow this plan?" },
        work: { agent: "change the code", needs: ["ok"] },
        check: { run: "echo x >> check", needs: ["work"] },
      });
      await run();
      answer();
      await run();
      finish("work");
      await run();
      await again();
      expect(ran("check")).toBe(2);

      plan({
        risk: { run: `echo '{"high":false}' > "$MSHR_RESULT"`, result: '{"high": true if risky}', inputs: [] },
        ok: { approve: "Deploy?", needs: ["risk"], when: { from: "risk", path: "high" } },
        report: { run: "echo x >> report", needs: ["risk", "ok"] },
      });
      await run();
      await again();
      expect(statuses().ok).toBe("skipped");
      expect(ran("report")).toBe(2);
    });
  });

  it("does not carry an approval into a new plan or through msh rerun", async () => {
    await approved();
    patchGraph(store, [{ op: "rerun", id: "ok" }]);
    await run();
    expect(statuses().ok).toBe("ready");
    answer();
    plan(release);
    await run();
    expect(statuses()).toMatchObject({ work: "cached", ok: "ready" });
  });

  it("refuses an answer to a question that is no longer open", async () => {
    plan(release);
    await run();
    finish("work");
    await run();
    const { ask } = asked();
    patchGraph(store, [{ op: "rerun", id: "work" }]);
    await run();
    expect(() => answerApproval(store, "ok", { ask, approved: true, text: "yes" })).toThrow(/no longer open/);
    finish("work");
    await run();
    const before = store.events().length;
    expect(() => answerApproval(store, "ok", { ask, approved: true, text: "yes" })).toThrow(/asked again/);
    expect(() => answerApproval(store, "work", { ask, approved: true, text: "yes" })).toThrow(/not an approval/);
    expect(store.events()).toHaveLength(before);
  });

  it("asks again instead of recording when declared inputs changed while the user was deciding", async () => {
    writeFileSync(join(root, "plan.md"), "v1");
    plan({ ok: { approve: "Follow plan.md?", inputs: ["plan.md"] } });
    await run();
    const { ask } = asked();
    writeFileSync(join(root, "plan.md"), "v2");
    expect(answer()).toEqual({ reasked: true, changed: ["plan.md (modified)"], rechecks: [], sentBack: [] });
    await run();
    expect(asked().ask).not.toBe(ask);
    expect(answer().reasked).toBe(false);
  });

  describe("when files the work before it depends on change while the user is deciding", () => {
    const write = (file: string, text: string) => writeFileSync(join(root, file), text);
    const ran = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;
    const check = (file: string): NodeSpec => ({ run: `grep -q good ${file}`, inputs: [file] });
    /** 작업을 마치고 검사가 통과해 사용자에게 물은 상태. */
    const waiting = async (nodes: Record<string, NodeSpec>) => {
      write("code", "good");
      write("other", "good");
      plan(nodes);
      await run();
      finish("work");
      await run();
      expect(statuses().ok).toBe("ready");
      return asked().ask;
    };
    const checked = {
      work: { agent: "change the code" },
      test: { ...check("code"), needs: ["work"] },
      lint: { ...check("other"), needs: ["work"] },
      ok: { approve: "Ship it?", needs: ["test", "lint"] },
      ship: { run: "echo shipped", needs: ["ok"], inputs: [] },
    } satisfies Record<string, NodeSpec>;

    it("does not record the approval, and runs only the checks that read the changed file", async () => {
      await waiting(checked);
      write("code", "bad");
      expect(answer()).toEqual({ reasked: true, changed: ["code (modified)"], rechecks: ["test"], sentBack: [] });
      await run();
      expect(statuses()).toEqual({ work: "succeeded", test: "failed", lint: "succeeded", ok: "blocked", ship: "blocked" });
      expect([ran("test"), ran("lint"), ran("ship")]).toEqual([2, 1, 0]);
    });

    it("asks a new question once the checks pass on the changed file, and takes that answer", async () => {
      const ask = await waiting(checked);
      write("code", "good, and better");
      expect(answer().reasked).toBe(true);
      await run();
      expect(asked().ask).not.toBe(ask);
      expect(answer().reasked).toBe(false);
      await run();
      expect(statuses().ship).toBe("succeeded");
    });

    it("sees added and removed files, and declared outputs", async () => {
      await waiting({ ...checked, test: { run: "cp code built; echo ok", inputs: ["code", "extra*"], outputs: ["built"], needs: ["work"] } });
      write("extra1", "");
      expect(answer().changed).toEqual(["extra1 (added)"]);
      await run();
      rmSync(join(root, "extra1"));
      write("built", "by hand");
      expect(answer()).toMatchObject({ changed: ["built (modified)", "extra1 (removed)"], rechecks: ["test"] });
      await run();
      expect(answer().reasked).toBe(false);
    });

    it("names a file only an agent declared, without handing the finished work out again", async () => {
      await waiting({ ...checked, work: { agent: "change the code", inputs: ["request"] } });
      write("request", "v2");
      expect(answer()).toMatchObject({ reasked: true, changed: ["request (added)"], rechecks: [] });
      await run();
      expect(statuses()).toMatchObject({ work: "succeeded", test: "succeeded", ok: "ready" });
      expect(answer().reasked).toBe(false);
    });

    it("takes the answer when the work itself changed what an earlier step read, or the file is back as it was", async () => {
      write("code", "good");
      write("other", "good");
      plan({ before: check("code"), ...checked, work: { agent: "change the code", needs: ["before"] } });
      await run();
      write("code", "good, by the agent");
      finish("work");
      await run();
      write("code", "bad");
      write("code", "good, by the agent");
      expect(answer().reasked).toBe(false);
    });

    it("keeps a rejection and its reason", async () => {
      await waiting({ ...checked, ok: { ...checked.ok, fixes: "work" } });
      write("code", "bad");
      expect(answer(false, "rename it first")).toMatchObject({ reasked: false, sentBack: ["work"] });
      await run();
      expect(claimNext(store, { only: "work" })!.note).toContain("rename it first");
    });

    it("leaves other work in progress alone", async () => {
      await waiting({ ...checked, side: { agent: "side work" }, notes: { agent: "write notes", needs: ["test"] } });
      const side = claimNext(store, { only: "side" })!.claim!;
      const notes = claimNext(store, { only: "notes" })!.claim!;
      write("code", "good too");
      answer();
      expect(statuses()).toMatchObject({ side: "claimed", notes: "claimed", test: "pending" });
      await run();
      for (const [id, claim] of [["side", side], ["notes", notes]] as const) completeAgent(store, id, { claim, summary: "done" });
      expect(statuses()).toMatchObject({ side: "succeeded", notes: "succeeded", ok: "ready" });
    });

    it("does not set a stopped graph going again", async () => {
      await waiting(checked);
      store.append({ type: "stop" });
      write("code", "bad");
      expect(answer().reasked).toBe(true);
      await run();
      expect(state().stopped).toBe(true);
      expect(ran("test")).toBe(1);
      store.append({ type: "reset" });
      await run();
      expect(statuses().test).toBe("failed");
    });

    it("checks everything again when a question was asked before the files were recorded", async () => {
      await waiting(checked);
      for (const file of ["key.json", "approved.json"]) rmSync(join(store.runDir("ok"), file));
      write("code", "bad");
      expect(answer()).toMatchObject({ changed: [], rechecks: ["lint", "test"] });
      await run();
      expect(statuses()).toMatchObject({ test: "failed", lint: "cached" });
    });
  });

  it("blocks later nodes on a rejection, or sends the reason back with fixes", async () => {
    plan(release);
    await run();
    finish("work");
    await run();
    answer(false, "rename it first");
    expect(statuses()).toEqual({ work: "succeeded", ok: "failed", merge: "blocked" });

    plan({ ...release, ok: { ...release.ok, fixes: "work" } });
    patchGraph(store, [{ op: "rerun", id: "work" }]);
    await run();
    finish("work");
    await run();
    expect(answer(false, "rename it first").sentBack).toEqual(["work"]);
    await run();
    expect(claimNext(store, { only: "work" })!.note).toContain("rename it first");
  });

  it("wakes the lead once per question while other work goes on, and again when nothing else can run", async () => {
    plan({ ok: { approve: "Ship it?" }, other: { agent: "write notes" }, last: { run: "true", needs: ["ok"] } });
    await run();
    const t = claimNext(store, { only: "other", client: "codex" })!;
    const events = store.events();
    expect(waitReason(state(), events, 0, false)).toBe("approval");
    expect(waitReason(state(), events, events.length, false)).toBeNull();
    completeAgent(store, "other", { claim: t.claim! });
    expect(waitReason(state(), store.events(), store.events().length, true)).toBe("approval");
    expect(wait()).toBe("approval");
  });

  it("shows as waiting for the user on the map and in the handoff", async () => {
    plan({ ok: { approve: "Ship it?" } });
    await run();
    const map = buildMapData(store.events())!;
    expect(map.nodes[0]).toMatchObject({ kind: "approval", phase: "user", owner: "user", text: "Ship it?", segments: [{ kind: "wait" }] });
    expect(map.pace).toBe("slow");
    expect(resumeGraph(store)!.next[0]).toMatchObject({ reason: expect.stringContaining("ask the user"), mutates: false });
  });

  it("forgets the question when the node is replaced by another kind", async () => {
    plan({ ok: { approve: "Ship it?" } });
    await run();
    patchGraph(store, [{ op: "replace", id: "ok", node: { agent: "ship it" } }]);
    await run();
    expect(statuses().ok).toBe("ready");
    expect(state().asks.size).toBe(0);
    expect(wait()).toBe("agent");
  });

  it("still reports a new question after ready agent work was handed out first", async () => {
    plan({ ok: { approve: "Go?" }, side: { agent: "side work" } });
    await run();
    const next = () => pollWait(store, readCursor(store), 0)?.reason;
    expect(next()).toBe("agent");
    claimNext(store, { only: "side" });
    expect(next()).toBe("approval");
    expect(next()).not.toBe("agent");
  });

  describe("with options to pick from", () => {
    const pick = {
      draft: { run: "echo drafts", inputs: [] },
      look: { approve: "Which layout?", needs: ["draft"], options: { side: "Sidebar on the left", tabs: "Tabs on top" }, recommend: "side" },
      side: { run: "echo side", needs: ["look"], when: { from: "look", equals: "side" } },
      tabs: { run: "cat $MSHR_UPSTREAM", needs: ["look"], when: { from: "look", equals: "tabs" } },
    } satisfies Record<string, NodeSpec>;
    const choose = (choice?: string, text = "") => answerApproval(store, "look", { ask: asked().ask, approved: true, text, choice });

    it("runs only the branch of the choice, and hands it on with the comment", async () => {
      plan(pick);
      await run();
      expect(asked()).toMatchObject({ options: [{ value: "side", text: "Sidebar on the left" }, { value: "tabs", text: "Tabs on top" }], recommend: "side", approve: expect.stringContaining('--option "..."') });
      choose("tabs", "but smaller");
      await run();
      expect(statuses()).toEqual({ draft: "succeeded", look: "succeeded", side: "skipped", tabs: "succeeded" });
      expect(JSON.parse(readFileSync(store.logPath("tabs"), "utf8")).look).toMatchObject({ result: "tabs", summary: "Tabs on top\n\nbut smaller" });
      // 승인을 다시 쓸 때도 고른 값이 남는다.
      store.append({ type: "reset" });
      await run();
      expect(statuses()).toMatchObject({ look: "cached", side: "skipped", tabs: "cached" });
      expect(buildMapData(store.events())!.nodes.find((n) => n.id === "look")).toMatchObject({ result: "tabs" });
    });

    it("records nothing without a choice, with an unknown one, or with one where there is nothing to pick", async () => {
      plan(pick);
      await run();
      expect(() => choose(undefined, "yes")).toThrow('look needs a choice: "side", "tabs"');
      expect(() => choose("Tabs on top")).toThrow(/not one of the options/);
      expect(statuses().look).toBe("ready");
      plan({ look: { approve: "Go?" } });
      await run();
      expect(() => choose("side")).toThrow(/no options/);
    });

    it("lets the user reject every option", async () => {
      plan(pick);
      await run();
      answerApproval(store, "look", { ask: asked().ask, approved: false, text: "neither" });
      expect(statuses()).toMatchObject({ look: "failed", side: "blocked", tabs: "blocked" });
      expect(state().nodes.get("look")!.result).toBeUndefined();
    });

    it("asks again when the options change", async () => {
      plan(pick);
      await run();
      const { ask } = asked();
      patchGraph(store, [{ op: "replace", id: "look", node: { ...pick.look, options: { ...pick.look.options, none: "No menu" } } }]);
      await run();
      expect(asked().ask).not.toBe(ask);
    });

    it("refuses a graph whose options are wrong, or whose readers look for something else", () => {
      const errors = (look: object, when: object = { from: "look", equals: "a" }) =>
        preparePlan({ version: 1, nodes: { look: { approve: "Which?", ...look }, next: { run: "true", needs: ["look"], when } } } as GraphSpec).errors.map((e) => e.message).join();
      expect(errors({ options: ["a", "b"], recommend: "b" })).toBe("");
      expect(errors({ options: ["{x}", "b"], recommend: "{x}", vars: { x: "a" } })).toBe("");
      expect(errors({ options: ["a"] })).toContain("2 to 6");
      expect(errors({ options: ["a", "a"] })).toContain("twice");
      expect(errors({ options: ["a", 2] })).toContain("quotes");
      expect(errors({ options: ["a", "b"], recommend: "c" })).toContain('one of "a", "b"');
      expect(errors({ recommend: "a" })).toContain("needs `options`");
      expect(errors({})).toContain("must declare");
      expect(errors({ options: ["a", "b"] }, { from: "look", equals: "c" })).toContain('can never be "c"');
      expect(errors({ options: ["a", "b"] }, { from: "look", path: "x" })).toContain("does not declare x");
    });
  });

  it("rejects fields that would bypass or not apply to an approval", () => {
    const errors = (node: NodeSpec) => validateGraph({ version: 1, nodes: { ok: node } }).map((e) => e.message).join();
    expect(errors({ approve: "Go?", optional: true })).toContain("`optional`");
    expect(errors({ approve: "Go?", runner: "claude" })).toContain("`runner`");
    expect(errors({ approve: " " })).toContain("question");
    expect(errors({ approve: "Go?", run: "true" })).toContain("exactly one");
  });
});

describe("agent output after a rerun with the same summary", () => {
  const nodes = { work: { agent: "fix a.txt" }, review: { agent: "review the change", needs: ["work"] } } satisfies Record<string, NodeSpec>;
  const rerunWith = async (text: string) => {
    patchGraph(store, [{ op: "rerun", id: "work" }]);
    await run();
    writeFileSync(join(root, "a.txt"), text);
    finish("work");
    await run();
  };

  it("hands the review out again when the files differ, and reuses it when they do not", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "base", "--allow-empty"], { cwd: root });
    writeFileSync(join(root, "a.txt"), "one");
    plan(nodes);
    await run();
    finish("work");
    await run();
    finish("review");
    await rerunWith("one");
    expect(statuses().review).toBe("cached");
    await rerunWith("two");
    expect(statuses().review).toBe("ready");
  });

  it("hands the review out again when there is no Git state to compare", async () => {
    plan(nodes);
    await run();
    finish("work");
    await run();
    finish("review");
    await rerunWith("one");
    expect(statuses().review).toBe("ready");
  });
});
