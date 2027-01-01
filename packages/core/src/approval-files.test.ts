import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { answerApproval, pendingApprovals } from "./approval.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { expandReviews, planWarnings, validateGraph } from "./graph.js";
import { buildMapData } from "./map.js";
import { patchGraph } from "./patch.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

/** 확인과 승인은 그때 본 파일에 대한 것이다: 파일이 바뀐 뒤에는 그 기록으로 나아가지 않는다. */
let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-approval-files-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (file: string, text: string) => writeFileSync(join(root, file), text);
const lines = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8").trim().split("\n") : []);
const plan = (nodes: Record<string, NodeSpec>, rest: Partial<GraphSpec> = {}) => {
  const graph = expandReviews({ version: 1, ...rest, nodes });
  expect(validateGraph(graph)).toEqual([]);
  store.append({ type: "plan", graph });
};
const state = () => deriveState(store.events());
const statuses = () => Object.fromEntries([...state().nodes].map(([id, ns]) => [id, ns.status]));
const run = () => runWorker(store, { pollMs: 20 });
const again = () => {
  store.append({ type: "reset" });
  return run();
};
const finish = async (id: string, edit?: () => void) => {
  const { claim } = claimNext(store, { only: id })!;
  edit?.();
  completeAgent(store, id, { claim: claim!, summary: "done" });
  await run();
};
const starts = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;
const handed = (id: string) => store.events().filter((e) => e.type === "claim" && e.id === id).length;
const asked = (id = "ok") => pendingApprovals(state()).find((a) => a.id === id)!;
const approve = (id = "ok") => answerApproval(store, id, { ask: asked(id).ask, approved: true, text: "yes" });
const good = (file: string): NodeSpec => ({ run: `grep -q good ${file}`, inputs: [file] });

describe("checks whose files changed before the question was asked", () => {
  const nodes = {
    test: good("code"),
    look: { agent: "review the code", needs: ["test"] },
    ok: { approve: "Ship it?", needs: ["look"] },
    ship: { run: "echo shipped >> shipped", needs: ["ok"] },
  } satisfies Record<string, NodeSpec>;

  it("run again first, and hold the question when they fail", async () => {
    write("code", "good");
    plan(nodes);
    await run();
    await finish("look", () => write("code", "bad"));
    expect(statuses()).toEqual({ test: "failed", look: "succeeded", ok: "blocked", ship: "blocked" });
  });

  it("run again alone when they pass, then the user is asked", async () => {
    write("code", "good");
    plan(nodes);
    await run();
    await finish("look", () => write("code", "good, edited"));
    expect([starts("test"), handed("look")]).toEqual([2, 1]);
    expect(asked().unchecked).toBeUndefined();
    expect(approve().reasked).toBe(false);
    await run();
    expect(lines("shipped")).toEqual(["shipped"]);
  });

  it("run again when the file was changed and put back while they ran", async () => {
    write("code", "good");
    plan({ test: { run: "cp code kept; if [ ! -e once ]; then touch once; echo x > code; cp kept code; fi", inputs: ["code"] }, ok: { approve: "Ship it?", needs: ["test"] } });
    await run();
    expect(starts("test")).toBe(2);
    expect(statuses().ok).toBe("ready");
  });

  it("are asked about after two more tries when they keep changing their own input, and the user is told", async () => {
    write("code", "good");
    plan({ test: { run: "echo x >> code", inputs: ["code"] }, ok: { approve: "Ship it?", needs: ["test"] } });
    await run();
    expect(starts("test")).toBe(3);
    expect(asked().unchecked).toEqual(["code"]);
    expect(buildMapData(store.events())!.nodes.find((n) => n.id === "ok")!.unchecked).toEqual(["code"]);
    expect(approve().reasked).toBe(false);
  });

  it("are named in a hint when they do not say which files they read", () => {
    const hints = (test: NodeSpec) => planWarnings({ version: 1, nodes: { test, ok: { approve: "Ship it?", needs: ["test"] }, ship: { run: "true", needs: ["ok"] }, done: { approve: "Done?", needs: ["ship"] } } }).map((w) => `${w.node}: ${w.message}`);
    expect(hints({ run: "true" })).toEqual([expect.stringMatching(/^ok: test has no inputs/), expect.stringMatching(/^done: test has no inputs/)]);
    expect(hints({ run: "true", inputs: [] })).toEqual([]);
  });

  it("do not include what was checked before the work, once a later check has read the file", async () => {
    write("code", "a good start");
    plan({
      before: { run: "! grep -q fixed code", inputs: ["code"] },
      work: { agent: "fix the code", needs: ["before"] },
      test: { ...good("code"), needs: ["work"] },
      ok: { approve: "Ship it?", needs: ["test"] },
    });
    await run();
    await finish("work", () => write("code", "good and fixed"));
    expect(starts("before")).toBe(1);
    expect(statuses().ok).toBe("ready");
  });

  it("do not hand finished work out again when their output changed, or undo what it edited", async () => {
    write("code", "good");
    write("schema", "1");
    plan({
      lint: { run: "cat code", inputs: ["code"] },
      gen: { run: "cat schema > client", inputs: ["schema"], outputs: ["client"] },
      work: { agent: "change the code", needs: ["lint", "gen"] },
      ok: { approve: "Ship it?", needs: ["work"] },
    });
    await run();
    await finish("work", () => {
      write("code", "good, by the agent");
      write("schema", "2");
      write("client", "2, by the agent");
    });
    expect([starts("lint"), starts("gen"), handed("work")]).toEqual([2, 1, 1]);
    expect(readFileSync(join(root, "client"), "utf8")).toBe("2, by the agent");
    expect(statuses().ok).toBe("ready");
  });

  it("take along the commands that use what they made, but repeat no other command", async () => {
    write("src", "1");
    write("version", "1");
    plan({
      build: { run: "cp src dist", inputs: ["src"], outputs: ["dist"] },
      pack: { run: "cp dist pack", needs: ["build"] },
      test: { run: "cat version", inputs: ["version"] },
      bump: { run: "echo x >> version; echo x >> bumps", needs: ["test"] },
      look: { agent: "look at the docs" },
      ok: { approve: "Ship it?", needs: ["pack", "bump", "look"] },
    });
    await run();
    await finish("look", () => write("src", "2"));
    expect(readFileSync(join(root, "pack"), "utf8")).toBe("2");
    expect([starts("test"), lines("bumps").length]).toEqual([2, 1]);
    expect(statuses().ok).toBe("ready");
  });

  it("never repeat a deployment that an earlier approval allowed", async () => {
    write("src", "1");
    plan({
      build: { run: "cp src dist", inputs: ["src"], outputs: ["dist"] },
      staging: { approve: "Deploy to staging?", needs: ["build"] },
      stage: { run: "echo x >> staged", needs: ["build", "staging"], inputs: ["dist", "src"] },
      look: { agent: "try staging", needs: ["stage"] },
      ok: { approve: "Deploy to production?", needs: ["look"] },
    });
    await run();
    approve("staging");
    await run();
    await finish("look", () => write("src", "2"));
    expect([starts("build"), lines("staged").length]).toEqual([2, 1]);
    expect(statuses().ok).toBe("ready");
  });
});

describe("a review of an agent's work", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd: root, stdio: "pipe" });
  const review = "work-review";
  const begin = async (work: Partial<NodeSpec> = {}, rest: Partial<GraphSpec> = {}) => {
    git("init", "-q");
    write("code", "base");
    write("other", "base");
    git("add", ".");
    // 일을 맡기기 전의 커밋 (--since는 초 단위다)
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "base"], { cwd: root, stdio: "pipe", env: { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" } });
    plan({ work: { agent: "change the code", review: "qa", ...work }, ok: { approve: "Merge it?", needs: [review] } }, rest);
    await run();
    await finish("work", () => write("code", "changed"));
  };

  it("is handed out again when the code changed while it was reviewed", async () => {
    await begin();
    await finish(review, () => write("code", "changed again"));
    expect(statuses()).toMatchObject({ work: "succeeded", [review]: "ready", ok: "pending" });
    await finish(review);
    expect(statuses().ok).toBe("ready");
    expect(approve().reasked).toBe(false);
  });

  it("is handed out again instead of recording an approval of code it has not seen", async () => {
    await begin();
    await finish(review);
    write("code", "slipped in");
    expect(approve()).toMatchObject({ reasked: true, changed: ["code (modified)"], rechecks: [review] });
    await run();
    expect(statuses()).toMatchObject({ work: "succeeded", [review]: "ready" });
  });

  it("still counts after a commit, and after files it did not review were added or edited", async () => {
    await begin();
    await finish(review, () => git("commit", "-qam", "work"));
    write("notes.txt", "mine");
    write("other", "edited");
    expect(statuses().ok).toBe("ready");
    expect(approve().reasked).toBe(false);
  });

  it("covers work that was committed before the review, and only the declared outputs when there are any", async () => {
    await begin();
    git("commit", "-qam", "work");
    store.append({ type: "requeue", ids: [review] });
    await run();
    await finish(review, () => write("code", "slipped in"));
    expect(statuses()[review]).toBe("ready");

    write("made", "1");
    plan({ work: { agent: "write it", review: "qa", outputs: ["made"] }, ok: { approve: "Merge it?", needs: [review] } });
    await run();
    await finish("work");
    await finish(review, () => write("code", "someone else's"));
    expect(statuses().ok).toBe("ready");
  });

  it("does not look at another team's files", async () => {
    await begin({ team: "a" }, { teams: { a: { owns: ["code"] }, b: { owns: ["other"] } } });
    write("other", "b is working");
    await finish(review, () => write("other", "b is done"));
    expect(statuses().ok).toBe("ready");
  });

  it("is repeated only once when reviewing itself changes a file, and the user is told", async () => {
    await begin();
    await finish(review, () => write("code", "touched 1"));
    await finish(review, () => write("code", "touched 2"));
    expect(handed(review)).toBe(2);
    expect(asked().unchecked).toEqual(["code"]);
  });
});

describe("files that only the approved commands list", () => {
  const ship = {
    ok: { approve: "Deploy dist?" },
    deploy: { run: "cat dist >> deployed", needs: ["ok"], inputs: ["dist"] },
  } satisfies Record<string, NodeSpec>;

  it("are part of what the user approves: changing them before or after the answer asks again", async () => {
    write("dist", "v1\n");
    plan(ship);
    await run();
    write("dist", "v2\n");
    expect(approve()).toMatchObject({ reasked: true, changed: ["dist (modified)"] });
    await run();
    expect(asked().changed).toEqual(["dist"]);
    approve();
    await run();
    await again();
    expect([statuses().ok, lines("deployed")]).toEqual(["cached", ["v2"]]);

    write("dist", "v3\n");
    expect(explainNode(store, state(), "ok").now.upToDate).toBe(false);
    await again();
    expect([statuses().ok, lines("deployed")]).toEqual(["ready", ["v2"]]);
    approve();
    await run();
    expect(lines("deployed")).toEqual(["v2", "v3"]);
  });

  it("must be unchanged for a retry or msh rerun under the same approval", async () => {
    write("dist", "v1\n");
    plan({ ...ship, deploy: { ...ship.deploy, run: "test -e up && cat dist >> deployed" } });
    await run();
    approve();
    await run();
    expect(statuses().deploy).toBe("failed");
    write("up", "");
    await again();
    expect(lines("deployed")).toEqual(["v1"]);
    patchGraph(store, [{ op: "rerun", id: "deploy" }]);
    await run();
    expect(lines("deployed")).toEqual(["v1", "v1"]);
    write("dist", "v2\n");
    patchGraph(store, [{ op: "rerun", id: "deploy" }]);
    await run();
    expect([statuses().ok, lines("deployed")]).toEqual(["ready", ["v1", "v1"]]);
  });

  it("may be changed by the approved commands themselves, which still run once per approval", async () => {
    write("version", "1\n");
    write("src", "a");
    plan({
      ok: { approve: "Release?" },
      bump: { run: "echo x >> version", needs: ["ok"], inputs: ["version"], outputs: ["version"] },
      build: { run: "cat src version > dist", needs: ["bump"], inputs: ["src", "version"], outputs: ["dist"] },
      publish: { run: "test -e up && echo x >> published", needs: ["build"], inputs: ["dist", "version"] },
    });
    await run();
    approve();
    await run();
    expect(statuses()).toMatchObject({ build: "succeeded", publish: "failed" });
    write("up", "");
    await again();
    await again();
    expect(statuses()).toEqual({ ok: "cached", bump: "cached", build: "cached", publish: "cached" });
    expect([lines("version").length, lines("published").length]).toEqual([2, 1]);
    write("dist", "by hand");
    await again();
    expect(statuses().ok).toBe("ready");
    expect(lines("published")).toHaveLength(1);
  });

  it("and the checked code are looked at again right before the first command starts", async () => {
    write("code", "good");
    plan({
      test: good("code"),
      ok: { approve: "Deploy?", needs: ["test"] },
      prepare: { agent: "prepare the server" },
      deploy: { run: "cat code >> deployed", needs: ["ok", "prepare"] },
    });
    await run();
    approve();
    await run();
    await finish("prepare", () => write("code", "bad"));
    expect(statuses()).toMatchObject({ test: "failed", ok: "blocked", deploy: "blocked" });
    expect(lines("deployed")).toEqual([]);
  });

  it("do not ask again for work an agent does under the approval, or for what another branch builds", async () => {
    write("doc", "1");
    plan({
      ok: { approve: "Follow this plan?" },
      work: { agent: "do it", needs: ["ok"] },
      side: { agent: "build the page", outputs: ["page"] },
      check: { run: "echo x >> checked", needs: ["ok"], inputs: ["doc"] },
      put: { run: "cat page", needs: ["ok", "side"], inputs: ["page"] },
    });
    await run();
    approve();
    await run();
    await finish("side", () => write("page", "made"));
    await finish("work", () => write("doc", "2"));
    await again();
    expect(statuses()).toMatchObject({ ok: "cached", work: "cached", side: "cached", put: "cached" });
  });
});

describe("files that change while an approved step runs", () => {
  /** 명령이 도는 동안 밖에서 고친다: running이 생기면 고치고 go를 만들어 끝나게 한다. */
  const slow = "touch running; while [ ! -e go ]; do sleep 0.02; done";
  const during = async (edit: () => void) => {
    const worker = run();
    while (!existsSync(join(root, "running"))) await new Promise((r) => setTimeout(r, 10));
    edit();
    write("go", "");
    await worker;
    rmSync(join(root, "running"));
    rmSync(join(root, "go"));
  };
  const draft = (prepare: Partial<NodeSpec> = {}) => ({
    ok: { approve: "Save it?", inputs: ["draft"] },
    prepare: { run: `echo x >> prepared; ${slow}`, needs: ["ok"], ...prepare },
    save: { run: "cat draft >> saved", needs: ["prepare"] },
  }) satisfies Record<string, NodeSpec>;

  it("are not used until the user approves them, and then the finished step is not repeated", async () => {
    write("draft", "v1\n");
    plan(draft({ title: "Prepare the folder" }));
    await run();
    approve();
    await during(() => write("draft", "v2\n"));
    expect([statuses(), lines("saved")]).toEqual([{ ok: "ready", prepare: "pending", save: "pending" }, []]);
    expect(asked()).toMatchObject({ changed: ["draft"], during: ["prepare"] });
    expect(buildMapData(store.events())!.nodes.find((n) => n.id === "ok")!.during).toEqual(["Prepare the folder"]);
    await again();
    expect(approve().reasked).toBe(false);
    await run();
    expect([lines("saved"), lines("prepared").length]).toEqual([["v2"], 1]);
    await again();
    expect([statuses().ok, lines("saved")]).toEqual(["cached", ["v2"]]);
  });

  it("start everything under the approval over when the step says it changes other files only", async () => {
    write("draft", "v1\n");
    plan(draft({ run: `cat draft >> prepared; ${slow}`, outputs: ["prepared"] }));
    await run();
    approve();
    await during(() => write("draft", "v2\n"));
    expect(asked()).toMatchObject({ changed: ["draft"] });
    expect(asked().during).toBeUndefined();
    approve();
    write("go", "");
    await run();
    expect([lines("prepared"), lines("saved")]).toEqual([["v1", "v2"], ["v2"]]);
  });

  it("are the step's own work when it lists them in outputs, even if other files changed too", async () => {
    write("version", "1\n");
    write("draft", "v1\n");
    const nodes = {
      ok: { approve: "Release?", inputs: ["draft"] },
      bump: { run: `echo x >> version; ${slow}`, needs: ["ok"], outputs: ["version"] },
      publish: { run: "cat version draft >> published", needs: ["bump"], inputs: ["version"] },
    } satisfies Record<string, NodeSpec>;
    plan(nodes);
    await run();
    approve();
    await during(() => {});
    expect(lines("published")).toEqual(["1", "x", "v1"]);

    plan({ ...nodes, bump: { ...nodes.bump, run: `${nodes.bump.run}; true` } });
    await run();
    approve();
    await during(() => write("draft", "v2\n"));
    expect(asked().changed).toEqual(["draft"]);
    expect(lines("published")).toHaveLength(3);
  });

  it("ask once about a step that changes its own input without saying so, and never repeat it", async () => {
    write("version", "1\n");
    plan({
      test: { run: "cat version", inputs: ["version"] },
      ok: { approve: "Release?", needs: ["test"] },
      bump: { run: "echo x >> version", needs: ["ok"], inputs: ["version"] },
      publish: { run: "echo x >> published", needs: ["bump"], inputs: ["version"] },
    });
    await run();
    approve();
    await run();
    expect(asked()).toMatchObject({ changed: ["version"], during: ["bump"] });
    approve();
    await run();
    await again();
    expect(Object.values(statuses())).toEqual(["cached", "cached", "cached", "cached"]);
    expect([lines("version").length, lines("published").length]).toEqual([2, 1]);
  });

  it("do not ask again when no command is left to run", async () => {
    write("version", "1\n");
    plan({ ok: { approve: "Release?" }, bump: { run: "echo x >> version", needs: ["ok"], inputs: ["version"] } });
    await run();
    approve();
    await run();
    await again();
    expect([statuses(), lines("version").length]).toEqual([{ ok: "cached", bump: "cached" }, 2]);
    write("version", "3\n");
    await again();
    expect(statuses().ok).toBe("ready");
  });

  it("start over when they change once more, when the user picks another option, or when earlier work was sent back", async () => {
    write("draft", "v1\n");
    const go = async (more: () => void | Promise<void>, choice = "a") => {
      plan({ ...draft(), ok: { approve: "Save it?", inputs: ["draft"], needs: ["write"], options: ["a", "b"] }, write: { run: "true", inputs: [] } });
      rmSync(join(root, "prepared"), { force: true });
      await run();
      answerApproval(store, "ok", { ask: asked().ask, approved: true, text: "", choice: "a" });
      await during(() => write("draft", `${Math.random()}\n`));
      await more();
      const first = answerApproval(store, "ok", { ask: asked().ask, approved: true, text: "", choice });
      if (first.reasked) {
        await run();
        answerApproval(store, "ok", { ask: asked().ask, approved: true, text: "", choice });
      }
      write("go", "");
      await run();
      rmSync(join(root, "go"));
      rmSync(join(root, "running"), { force: true });
      return lines("prepared").length;
    };
    expect(await go(() => {})).toBe(1);
    expect(await go(() => write("draft", "by hand"))).toBe(2);
    expect(await go(() => {}, "b")).toBe(2);
    expect(await go(async () => {
      patchGraph(store, [{ op: "rerun", id: "write" }]);
      await run();
    })).toBe(2);
  });

  it("hold back the other commands of the approval until the running step is done", async () => {
    write("draft", "v1\n");
    plan({ ...draft(), side: { agent: "check the server" }, save: { run: "cat draft >> saved", needs: ["ok", "side"] } });
    await run();
    approve();
    await during(() => {
      write("draft", "v2\n");
      const { claim } = claimNext(store, { only: "side" })!;
      completeAgent(store, "side", { claim: claim!, summary: "done" });
    });
    expect([statuses().ok, lines("saved")]).toEqual(["ready", []]);
  });

  it("are an agent's own work when it has no outputs, because it was approved to edit", async () => {
    write("draft", "v1\n");
    plan({ ok: { approve: "Edit it?", inputs: ["draft"] }, edit: { agent: "edit the draft", needs: ["ok"] }, side: { agent: "check the server" }, save: { run: "cat draft >> saved", needs: ["ok", "side"] } });
    await run();
    approve();
    await run();
    await finish("edit", () => write("draft", "v2\n"));
    await finish("side");
    expect(lines("saved")).toEqual(["v2"]);
  });
});
