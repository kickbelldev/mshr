import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { answerApproval } from "./approval.js";
import { diagnoseGraph } from "./doctor.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { readKeyRecord } from "./key-record.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-later-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (file: string) => join(root, file);
const read = (file: string) => readFileSync(at(file), "utf8").trim().split("\n").join("|");
const put = (file: string, text: string) => writeFileSync(at(file), `${text}\n`);
const state = () => deriveState(store.events());
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
const why = (id: string) => explainNode(store, state(), id).now;
const fileWarnings = () => diagnoseGraph(store)!.warnings.filter((w) => w.code !== "plan");
/** 이 노드가 시작한 횟수. */
const runs = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;
const again = async () => {
  store.append({ type: "reset" });
  await runWorker(store);
};
const plan = async (graph: GraphSpec) => {
  store.append({ type: "plan", graph });
  await runWorker(store);
};

// 고치는 쪽은 부를 때마다 한 줄을 더한다: 또 불렀거나 고친 내용이 사라졌으면 파일에 드러난다.
const runners = {
  writer: "cat > prompt-write; cp brief.md a.md; echo DONE",
  editor: "cat > prompt-edit; echo edited >> a.md; if [ -f fail ]; then exit 1; fi; echo DONE",
};
const byAgent: NodeSpec = { agent: "write a.md", runner: "writer", inputs: ["brief.md"], outputs: ["a.md"] };
const byCommand: NodeSpec = { run: "cp brief.md a.md", inputs: ["brief.md"], outputs: ["a.md"] };
const edit: NodeSpec = { agent: "improve a.md", runner: "editor", needs: ["write"] };
const publish: NodeSpec = { run: "cat a.md", needs: ["edit"], inputs: [] };
const graph = (write: NodeSpec, more: Partial<NodeSpec> = {}, nodes: GraphSpec["nodes"] = {}): GraphSpec => ({
  version: 1, runners, nodes: { write, edit: { ...edit, ...more }, publish, ...nodes },
});
const allCached = { write: "cached", edit: "cached", publish: "cached" };

describe.each([["an agent", byAgent], ["a command", byCommand]])("a step that changes the files %s made", (_who, write) => {
  it.each<[string, Partial<NodeSpec>]>([
    ["declares nothing", {}],
    ["declares them as outputs", { outputs: ["a.md"] }],
    ["declares them as inputs", { inputs: ["a.md"] }],
    ["declares them as both", { inputs: ["a.md"], outputs: ["a.md"] }],
  ])("is not done again, and its changes stay, when it %s", async (_how, more) => {
    put("brief.md", "one");
    await plan(graph(write, more));
    expect(fileWarnings()).toEqual([]);
    for (const id of ["write", "edit", "publish"]) expect(why(id).upToDate).toBe(true);
    await again();
    await again();
    expect(statuses()).toEqual(allCached);
    // 같은 계획을 다시 올려도 같다.
    await plan(graph(write, more));
    expect(statuses()).toEqual(allCached);
    expect(read("a.md")).toBe("one|edited");
    expect([runs("write"), runs("edit"), runs("publish")]).toEqual([1, 1, 1]);
  });

  it("is done again on the new files when the first step has new work", async () => {
    put("brief.md", "one");
    await plan(graph(write));
    put("brief.md", "two");
    await again();
    expect(read("a.md")).toBe("two|edited");
    // 되돌린 입력의 결과는 둘 다 캐시에 있지만, 앞이 파일을 새로 만들었으므로 고치는 일도 다시 한다.
    put("brief.md", "one");
    await again();
    expect(read("a.md")).toBe("one|edited");
    expect(runs("edit")).toBe(3);
    await again();
    expect(statuses()).toEqual(allCached);
  });

  it("keeps what the user changed after it, without doing it again", async () => {
    put("brief.md", "one");
    await plan(graph(write, { outputs: ["a.md"] }));
    put("a.md", "my words");
    await again();
    expect(read("a.md")).toBe("my words");
    expect(statuses()).toEqual({ write: "cached", edit: "cached", publish: "succeeded" });
    expect(state().nodes.get("publish")!.summary).toContain("my words");
    await again();
    expect(statuses()).toEqual(allCached);
  });
});

describe("several steps on the same files", () => {
  it("sees through each of them, also when they add and delete files", async () => {
    put("brief.md", "one");
    await plan({
      version: 1,
      runners: { one: "cat > /dev/null; mkdir -p d; cp brief.md d/a.md; cp brief.md d/b.md; echo DONE", two: "cat > /dev/null; cat d/b.md >> d/a.md; rm d/b.md; echo DONE", three: "cat > /dev/null; echo x >> d/a.md; echo new > d/c.md; echo DONE" },
      nodes: {
        write: { agent: "write", runner: "one", inputs: ["brief.md"], outputs: ["d"] },
        merge: { agent: "merge b into a", runner: "two", needs: ["write"] },
        extend: { agent: "extend", runner: "three", needs: ["merge"], outputs: ["d/**"] },
      },
    });
    for (let i = 0; i < 2; i++) {
      await again();
      expect(statuses()).toEqual({ write: "cached", merge: "cached", extend: "cached" });
    }
    expect(read("d/a.md")).toBe("one|one|x");
    expect(existsSync(at("d/b.md"))).toBe(false);
  });

  it("does not take a change for its own when a step beside it may have made it", async () => {
    put("brief.md", "one");
    // look와 edit은 나란히 돌고 둘 다 a.md를 읽는다. 어느 쪽도 고친다고 적지 않았다.
    const reader = "cat > /dev/null; cp a.md seen; until [ $(wc -l < a.md) = 2 ]; do sleep 0.02; done; sleep 0.2; echo DONE";
    await plan({ ...graph(byAgent, {}, { look: { agent: "sum up a.md", runner: "reader", needs: ["write"], inputs: ["a.md"] } }), runners: { ...runners, reader } });
    await again();
    expect(runs("edit")).toBe(1);
    expect(runs("look")).toBe(2);
    expect(read("seen")).toBe("one|edited");
  });
});

describe("changes that are not the step's own", () => {
  it("does the step again when a command that always runs made the files again", async () => {
    put("brief.md", "one");
    await plan(graph({ run: "cp brief.md a.md", outputs: ["a.md"] }));
    await again();
    expect(read("a.md")).toBe("one|edited");
    expect(readKeyRecord(store, "edit")!.reasons).toEqual(["write made a.md again, so what this step had changed in it is gone"]);
  });

  it("starts from the command's own files when the step itself has to run again", async () => {
    put("brief.md", "one");
    await plan(graph(byCommand));
    await plan(graph(byCommand, { agent: "improve a.md more" }));
    expect(read("a.md")).toBe("one|edited");
    expect(runs("edit")).toBe(2);

    put("fail", "");
    await plan(graph(byCommand, { agent: "improve a.md even more" }));
    expect(statuses()).toMatchObject({ edit: "failed" });
    rmSync(at("fail"));
    await again();
    expect(read("a.md")).toBe("one|edited");
  });

  it("starts from the command's own files when the step's result is too old to use", async () => {
    put("brief.md", "one");
    await plan(graph(byCommand, { maxAge: "1d" }));
    const entry = join(store.dir, "cache", `${state().nodes.get("edit")!.key}.json`);
    writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, "utf8")), made: new Date(Date.now() - 2 * 86_400_000).toISOString() }));
    await again();
    expect(read("a.md")).toBe("one|edited");
    expect([runs("write"), runs("edit")]).toEqual([2, 2]);
  });

  it("still passes on what the user changed in a file the step did not declare", async () => {
    put("brief.md", "one");
    const translate = { version: 1 as const, runners: { ...runners, slow: "cat > /dev/null; cp a.md b.md; if [ ! -f once ]; then touch once; echo mine >> a.md; fi; echo DONE" } };
    // 도는 동안 사용자가 a.md를 고친 것을 흉내 낸다. 이 노드는 b.md만 만든다고 적었다.
    await plan({ ...translate, nodes: { write: byAgent, translate: { agent: "translate", runner: "slow", needs: ["write"], outputs: ["b.md"] } } });
    expect(read("b.md")).toBe("one");
    await again();
    expect(read("b.md")).toBe("one|mine");
    await again();
    expect(statuses()).toEqual({ write: "cached", translate: "cached" });
  });

  it("tells the writing agent about the user's edits, not about those of the next step", async () => {
    put("brief.md", "one");
    await plan(graph(byAgent, { outputs: ["a.md"] }));
    put("brief.md", "two");
    await again();
    expect(read("prompt-write")).not.toMatch(/edited/);
    expect(read("prompt-edit")).not.toMatch(/edited/);
    put("a.md", "my words");
    put("brief.md", "three");
    await again();
    expect(read("prompt-write")).toMatch(/edited a\.md after you last finished/);
  });
});

describe("with approvals, subagents and worktrees", () => {
  it("does not ask the user again about files the approved step changed", async () => {
    put("brief.md", "one");
    await plan(graph(byAgent, { needs: ["ok"] }, { ok: { approve: "improve it?", needs: ["write"] } }));
    answerApproval(store, "ok", { ask: state().asks.get("ok")!.id, approved: true, text: "yes" });
    await runWorker(store);
    await again();
    expect(statuses()).toEqual({ ...allCached, ok: "cached" });
    expect(read("a.md")).toBe("one|edited");
  });

  it("works the same for work handed to the host's subagents", async () => {
    put("brief.md", "one");
    const { runner: _w, ...write } = byAgent;
    const { runner: _e, ...improve } = edit;
    await plan({ version: 1, nodes: { write, edit: improve, publish } });
    const first = claimNext(store)!;
    put("a.md", "one");
    completeAgent(store, "write", { claim: first.claim!, summary: "wrote" });
    await runWorker(store);
    const second = claimNext(store)!;
    put("a.md", "better");
    completeAgent(store, "edit", { claim: second.claim!, summary: "improved" });
    await runWorker(store);
    await again();
    expect(statuses()).toEqual(allCached);
    expect(claimNext(store)).toBeNull();
  });

  it("works the same when each agent runs in its own worktree", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    put("brief.md", "one");
    git("add", "brief.md");
    git("commit", "-qm", "init");
    await plan({ ...graph(byAgent), org: { isolation: "worktree" } });
    expect(read("a.md")).toBe("one|edited");
    await again();
    expect(statuses()).toEqual(allCached);
    expect(runs("edit")).toBe(1);
  });
});
