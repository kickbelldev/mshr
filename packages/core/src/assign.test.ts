import { currentPlan } from "./plan.js";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent, failAgent, takeover } from "./agent.js";
import { Refusal, transition } from "./assign.js";
import { runWorker } from "./engine.js";
import { editMembers, loadMembers, memberWorktree, updateMember } from "./session.js";
import { readNotes } from "./notes.js";
import { patchGraph, StaleGraph } from "./patch.js";
import { deriveState } from "./state.js";
import { publicNodeState } from "./node-state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { commitWorkspace, installPlan, planApply, worktreePath } from "./worktree.js";

const SRC = dirname(fileURLToPath(import.meta.url));

let root: string;
let store: Store;

/** 테스트용: 멤버를 (없으면) 등록하고 그 세션을 돌려준다. */
const hire = (m: { name: string; team: string; roles: string[] }) => {
  const { name, ...fields } = m;
  const cur = loadMembers(store)[name];
  return { name, session: (cur ?? updateMember(store, name, fields)).session };
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-assign-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const lead: GraphSpec = {
  version: 1,
  nodes: { a: { agent: "do a" }, b: { agent: "do b" }, c: { agent: "do c" }, after: { run: "echo after", needs: ["a"] } },
};
const status = (id: string) => deriveState(store.events()).nodes.get(id)?.status;

describe("one writer for assignments", () => {
  it("requires an explicit revoke selector even from untyped callers", async () => {
    store.append({ type: "plan", graph: lead });
    await runWorker(store);
    const task = claimNext(store)!;
    // JavaScript or JSON callers can omit the selector despite the TypeScript union.
    // @ts-expect-error missing selection
    expect(() => transition(store, { type: "revoke", reason: "session unavailable" })).toThrow(/needs a session id/);
    expect(status(task.id)).toBe("claimed");
  });

  it("writes claim, release, stage and applied events only in assign.ts", () => {
    const offenders: string[] = [];
    const dirs = [SRC, join(SRC, "..", "..", "cli", "src")];
    const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "assign.ts").map((f) => join(d, f)));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      // 명령(decide/transition의 인자)은 괜찮고, 이벤트를 직접 기록하는 것만 막는다
      for (const m of text.matchAll(/append\(\{\s*type: "(claim|release|stage|applied)"/g)) offenders.push(`${f}: ${m[1]}`);
      // 배정의 finish(claim token을 담은 것)도 assign.ts만 만든다
      if (/append\(\{[^}]*type: "finish"[^}]*\bclaim\b/.test(text)) offenders.push(`${f}: finish with claim`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("assignment state machine", () => {
  it("accepts a result only from the assignment that holds the node now", async () => {
    store.append({ type: "plan", graph: lead });
    await runWorker(store, { pollMs: 20 });
    const first = claimNext(store, { only: "a" })!;
    transition(store, { type: "revoke", ids: ["a"], reason: "test" });
    const second = claimNext(store, { only: "a" })!;
    expect(second.claim).not.toBe(first.claim);
    // 이전 담당자의 늦은 done/fail은 거절되고 아무것도 기록되지 않는다
    expect(() => completeAgent(store, "a", { claim: first.claim!, summary: "late" })).toThrow(Refusal);
    expect(() => failAgent(store, "a", { claim: first.claim!, reason: "late" })).toThrow(/no longer assigned to you/);
    expect(status("a")).toBe("claimed");
    completeAgent(store, "a", { claim: second.claim!, summary: "on time" });
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "succeeded", summary: "on time" });
    // 끝난 배정의 token으로 다시 끝낼 수 없다
    expect(() => completeAgent(store, "a", { claim: second.claim!, summary: "again" })).toThrow(/no longer assigned/);
  });

  it("lets the lead take over a failed or claimed node, ending the earlier assignment", async () => {
    store.append({ type: "plan", graph: lead });
    await runWorker(store, { pollMs: 20 });
    const held = claimNext(store, { only: "b" })!;
    failAgent(store, "b", { claim: held.claim!, reason: "stuck" });
    expect(status("b")).toBe("failed");
    expect(() => completeAgent(store, "b", { claim: held.claim!, summary: "x" })).toThrow(/no longer assigned/);
    completeAgent(store, "b", { takeover: true, planId: currentPlan(store.events())!.id, summary: "fixed by the lead" });
    expect(status("b")).toBe("succeeded");

    const c = claimNext(store, { only: "c" })!;
    const mine = takeover(store, "c", currentPlan(store.events())!.id);
    expect(() => completeAgent(store, "c", { claim: c.claim!, summary: "old holder" })).toThrow(/no longer assigned/);
    completeAgent(store, "c", { claim: mine, summary: "lead" });
    expect(status("c")).toBe("succeeded");
    // 끝난 노드는 넘겨받을 수 없다 (다시 하려면 rerun)
    expect(() => takeover(store, "c", currentPlan(store.events())!.id)).toThrow(/only a ready, claimed or failed node/);
  });

  it("records nothing when describing the task fails", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { up: { run: "echo up" }, x: { agent: "use up", needs: ["up"] } } } });
    await runWorker(store, { pollMs: 20 });
    const outputLog = store.outputLog.bind(store);
    store.outputLog = () => {
      throw new Error("disk gone");
    };
    const n = store.events().length;
    expect(() => claimNext(store)).toThrow(/disk gone/);
    store.outputLog = outputLog;
    expect(store.events().length).toBe(n);
    expect(status("x")).toBe("ready");
  });

  it("does not start a command chosen from a graph that changed before the start was recorded", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { x: { run: "touch ran-old" } } } });
    const withLock = store.withLock.bind(store);
    let patched = false;
    store.withLock = ((fn: () => unknown, o?: { timeoutMs?: number }) => {
      // 워커가 x를 고른 뒤, 시작을 기록하기 전에 그래프가 바뀐다
      if (!patched && deriveState(store.events()).nodes.get("x")?.status === "pending" && store.events().some((e) => e.type === "plan")) {
        patched = true;
        patchGraph(store, [{ op: "replace", id: "x", node: { run: "touch ran-new" } }]);
      }
      return withLock(fn as () => never, o);
    }) as typeof store.withLock;
    await runWorker(store, { pollMs: 20 });
    expect(patched).toBe(true);
    expect(existsSync(join(root, "ran-old"))).toBe(false);
    expect(existsSync(join(root, "ran-new"))).toBe(true);
  });

  it("reads only an explicit token or takeover: true, never the lack of a token", async () => {
    store.append({ type: "plan", graph: lead });
    await runWorker(store, { pollMs: 20 });
    const t = claimNext(store, { only: "a" })!;
    const n = store.events().length;
    expect(() => failAgent(store, "a", { reason: "x" } as never)).toThrow(/exactly one/);
    expect(() => failAgent(store, "a", { takeover: false, reason: "x" } as never)).toThrow(/exactly one/);
    expect(() => completeAgent(store, "a", { takeover: "yes", summary: "x" } as never)).toThrow(/exactly one/);
    // 토큰 없는 완료 기록은 배정된 노드를 끝내지 못한다 (워커의 실행 결과만 토큰 없이 받는다)
    store.append({ type: "finish", id: "a", status: "succeeded", summary: "no token" });
    expect(store.events().length).toBe(n + 1);
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "claimed", claimToken: t.claim });
    // 상태 조회에는 token이 없다
    expect(publicNodeState(deriveState(store.events()).nodes.get("a")!)).not.toHaveProperty("claimToken");
  });

  it("refuses graph edits computed from an older revision", () => {
    store.append({ type: "plan", graph: lead });
    const rev = deriveState(store.events()).rev;
    patchGraph(store, [{ op: "add", id: "x", node: { run: "true" } }]);
    expect(() => patchGraph(store, [{ op: "add", id: "y", node: { run: "true" } }], { rev })).toThrow(StaleGraph);
    expect(deriveState(store.events()).graph!.nodes.y).toBeUndefined();
  });

  it("treats msh run's reset as a new graph revision, so earlier worker decisions do not count", () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "true" }, b: { run: "true", needs: ["a"] } } } });
    store.append({ type: "start", id: "a", key: "ka" });
    store.append({ type: "finish", id: "a", status: "succeeded", key: "ka", summary: "a" });
    const rev = deriveState(store.events()).rev;
    store.append({ type: "reset" });
    store.append({ type: "start", id: "b", key: "kb", rev });
    expect(deriveState(store.events()).nodes.get("b")?.status).toBe("pending");
  });

  it("records the lead as the answerer when the lead takes over a question", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { q: { agent: "which format?", role: "be", askedBy: "x" } } } });
    await runWorker(store, { pollMs: 20 });
    claimNext(store, { member: hire({ name: "m", team: "t", roles: ["be"] }) });
    completeAgent(store, "q", { takeover: true, planId: currentPlan(store.events())!.id, summary: "json" });
    expect(readNotes(store, "be")).toContain("A from lead: json");
  });

  it("ignores worker events computed from an older graph", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "old" } } } });
    const rev = deriveState(store.events()).rev;
    patchGraph(store, [{ op: "replace", id: "a", node: { agent: "new" } }]);
    store.append({ type: "ready", id: "a", key: "old-key", rev });
    expect(status("a")).toBe("pending");
    store.append({ type: "ready", id: "a", key: "new-key", rev: deriveState(store.events()).rev });
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "ready", key: "new-key" });
  });
});

describe("applying a member's worktree", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const setup = async (node: GraphSpec["nodes"][string], opts: { register?: boolean; files?: Record<string, string> } = {}) => {
    git(root, "init", "-q");
    writeFileSync(join(root, ".gitignore"), ".mshr\n");
    for (const [f, text] of Object.entries(opts.files ?? { "a.txt": "one\n" })) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    git(root, "add", "-A");
    git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    process.env.MSHR_WORKTREES = join(root, ".wt");
    const graph: GraphSpec = { version: 1, teams: { t: { owns: ["**"] } }, org: { isolation: "worktree" }, nodes: { edit: node } };
    store.append({ type: "plan", graph });
    const { session } = updateMember(store, "m", { team: "t", roles: ["dev"] });
    await runWorker(store, { pollMs: 20 });
    // worktree는 claim 때 세션 id에서 나온 경로로 만들어진다.
    const task = claimNext(store, { member: { name: "m", session } })!;
    const worktree = memberWorktree(store, { name: "m", session });
    expect(task.workspace).toBe(worktree);
    // 등록이 사라져도 완료는 claim에 기록된 작업 공간을 쓴다
    if (opts.register === false) editMembers(store, (members) => void delete members["m"]);
    return { worktree, claim: task.claim!, session };
  };
  afterEach(() => {
    delete process.env.MSHR_WORKTREES;
  });

  it("checks declared outputs in the worktree before anything reaches the main tree", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev", outputs: ["out.txt"] });
    writeFileSync(join(worktree, "changed.txt"), "changed\n");
    expect(() => completeAgent(store, "edit", { claim, summary: "partial" })).toThrow(/no file matches/);
    expect(existsSync(join(root, "changed.txt"))).toBe(false); // 본 트리는 그대로
    expect(store.events().some((e) => e.type === "stage")).toBe(false);
    writeFileSync(join(worktree, "out.txt"), "out\n");
    expect(completeAgent(store, "edit", { claim, summary: "complete" })).toEqual({});
    expect(readFileSync(join(root, "changed.txt"), "utf8")).toBe("changed\n");
    expect(readFileSync(join(root, "out.txt"), "utf8")).toBe("out\n");
    expect(status("edit")).toBe("succeeded");
  });

  /** 지난 done이 stage까지(installed면 설치까지) 하고 applied 전에 멈춘 상태를 만든다. */
  const stopAfterStage = (worktree: string, claim: string, installed: boolean) => {
    const ns = deriveState(store.events()).nodes.get("edit")!;
    const to = commitWorkspace(worktree, "edit: first", ["node_modules"]);
    const p = planApply(store, worktree, ns.checkpoint ?? ns.claimBase!, to, `${claim}/${to}`);
    if (!p.ok) throw new Error(p.error);
    transition(store, { type: "stage", id: "edit", token: claim, to, plan: p.plan });
    if (installed) expect(installPlan(store, p.plan)).toEqual({ ok: true });
  };

  it("resumes after a stop between installing and the checkpoint without applying twice", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    writeFileSync(join(worktree, "a.txt"), "one\ntwo\n");
    stopAfterStage(worktree, claim, true);
    // 멤버가 하나 더 고치고 다시 done
    writeFileSync(join(worktree, "a.txt"), "one\ntwo\nthree\n");
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    expect(status("edit")).toBe("succeeded");
    expect(store.events().filter((e) => e.type === "applied")).toHaveLength(2);
  });

  it("keeps another change to the same file when resuming (compares with the planned result, not the member's commit)", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" }, { files: { "a.txt": lines.join("\n") + "\n" } });
    // 다른 멤버가 먼저 같은 파일의 먼 곳을 고쳐 반영했다
    writeFileSync(join(root, "a.txt"), lines.map((l, i) => (i === 18 ? "theirs" : l)).join("\n") + "\n");
    writeFileSync(join(worktree, "a.txt"), lines.map((l, i) => (i === 1 ? "mine" : l)).join("\n") + "\n");
    stopAfterStage(worktree, claim, true);
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    const text = readFileSync(join(root, "a.txt"), "utf8");
    expect(text).toContain("mine");
    expect(text).toContain("theirs");
    expect(status("edit")).toBe("succeeded");
  });

  it("installs a staged change to a non-ASCII path and a mode-only change after a stop before installing", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" }, { files: { "a.txt": "one\n", "run.sh": "echo hi\n" } });
    mkdirSync(join(worktree, "문서"), { recursive: true });
    writeFileSync(join(worktree, "문서", "메모.txt"), "안녕\n");
    chmodSync(join(worktree, "run.sh"), 0o755);
    stopAfterStage(worktree, claim, false);
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "문서", "메모.txt"), "utf8")).toBe("안녕\n");
    expect(statSync(join(root, "run.sh")).mode & 0o100).toBe(0o100);
    expect(status("edit")).toBe("succeeded");
  });

  it("applies a first change even when the main tree looks like it already has it (repeated lines)", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" }, { files: { "a.txt": "x\nx\n" } });
    writeFileSync(join(worktree, "a.txt"), "x\nx\nx\n");
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("x\nx\nx\n");
  });

  it("leaves Git's checkout rules to Git: line endings, a directory replaced by a file", async () => {
    const { worktree, claim } = await setup(
      { agent: "edit", team: "t", role: "dev" },
      { files: { ".gitattributes": "*.txt text eol=crlf\n", "a.txt": "one\r\n", "secret.cfg": "k=1\n", "d/x.cfg": "x\n" } },
    );
    writeFileSync(join(worktree, "new.txt"), "a\nb\n");
    writeFileSync(join(worktree, "secret.cfg"), "k=2\n");
    rmSync(join(worktree, "d"), { recursive: true });
    writeFileSync(join(worktree, "d"), "now a file\n");
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "new.txt"), "utf8")).toBe("a\r\nb\r\n");
    expect(readFileSync(join(root, "secret.cfg"), "utf8")).toBe("k=2\n");
    expect(readFileSync(join(root, "d"), "utf8")).toBe("now a file\n");
  });

  it("writes nothing when a planned file changed before installing, or a parent became a link out of the tree", async () => {
    const { worktree } = await setup({ agent: "edit", team: "t", role: "dev" }, { files: { "a.txt": "one\n", "d/f.txt": "f\n" } });
    const base = deriveState(store.events()).nodes.get("edit")!.claimBase!;
    writeFileSync(join(worktree, "a.txt"), "one\nmine\n");
    writeFileSync(join(worktree, "d", "f.txt"), "f\nmine\n");
    const to = commitWorkspace(worktree, "edit", ["node_modules"]);
    const p = planApply(store, worktree, base, to, "test");
    if (!p.ok) throw new Error(p.error);
    writeFileSync(join(root, "a.txt"), "one\nsaved by the user\n");
    expect(installPlan(store, p.plan)).toMatchObject({ ok: false, error: expect.stringMatching(/a\.txt/) });
    expect(readFileSync(join(root, "d", "f.txt"), "utf8")).toBe("f\n");
    writeFileSync(join(root, "a.txt"), "one\n");
    const outside = mkdtempSync(join(tmpdir(), "mshr-outside-"));
    writeFileSync(join(outside, "f.txt"), "f\n");
    rmSync(join(root, "d"), { recursive: true });
    symlinkSync(outside, join(root, "d"));
    expect(installPlan(store, p.plan).ok).toBe(false);
    expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("f\n");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\n");
    rmSync(outside, { recursive: true, force: true });
  });

  it("gives a member its current assignment again instead of resetting its worktree for another", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    patchGraph(store, [{ op: "add", id: "other", node: { agent: "other", team: "t", role: "dev" } }]);
    await runWorker(store, { pollMs: 20 });
    writeFileSync(join(worktree, "a.txt"), "one\nin progress\n");
    const again = claimNext(store, { member: hire({ name: "m", team: "t", roles: ["dev"] }) })!;
    expect(again).toMatchObject({ id: "edit", claim, holding: true });
    expect(readFileSync(join(worktree, "a.txt"), "utf8")).toBe("one\nin progress\n");
    expect(status("other")).toBe("ready");
  });

  it("keeps the planned trees as refs until the change is confirmed, so git gc cannot drop them", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    writeFileSync(join(worktree, "a.txt"), "one\ntwo\n");
    stopAfterStage(worktree, claim, false);
    const plan = deriveState(store.events()).nodes.get("edit")!.stagedPlan!;
    // ref는 배정마다 고유하다 (같은 결과 트리를 만드는 다른 배정과 겹치지 않게)
    expect(plan.ref).toContain(claim);
    expect(git(root, "rev-parse", `${plan.ref}/after`).trim()).toBe(plan.after);
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(git(root, "for-each-ref", "refs/mshr/plans/").trim()).toBe("");
    expect(git(root, "for-each-ref", "refs/mshr/kept/").trim()).toBe(""); // 반영된 작업은 남길 것이 없다
  });

  it("gives every graph, member session and headless run its own worktree path", () => {
    const m = (member: string, session = "s1") => ({ member, session });
    expect(worktreePath(root, undefined, m("api--web-dev-1"))).not.toBe(worktreePath(root, "api", m("web-dev-1")));
    expect(worktreePath(root, "api", m("web-dev-1"))).not.toBe(worktreePath(root, undefined, m("web-dev-1")));
    // 같은 이름의 새 세션, 이름이 겹치는 러너
    expect(worktreePath(root, undefined, m("dev-1", "s1"))).not.toBe(worktreePath(root, undefined, m("dev-1", "s2")));
    expect(worktreePath(root, undefined, { run: "dev-1", attempt: "s1" })).not.toBe(worktreePath(root, undefined, m("dev-1", "s1")));
  });

  it("keeps the assignment when installing is blocked, so the same done works after restoring the files", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    writeFileSync(join(worktree, "a.txt"), "one\ntwo\n");
    stopAfterStage(worktree, claim, false);
    const plan = deriveState(store.events()).nodes.get("edit")!.stagedPlan!;
    writeFileSync(join(root, "a.txt"), "on"); // Git이 쓰다가 멈춘 것처럼 일부만 남았다
    expect(() => completeAgent(store, "edit", { claim, summary: "done" })).toThrow(/assignment is kept.*same msh done/s);
    expect(status("edit")).toBe("claimed");
    git(root, "restore", `--source=${plan.ref}/after`, "--worktree", "--", "a.txt");
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(status("edit")).toBe("succeeded");
  });

  it("identifies a member by its session: a stopped session cannot claim, and its cleanup leaves the new session alone", async () => {
    const { session: old } = await setup({ agent: "edit", team: "t", role: "dev" });
    patchGraph(store, [{ op: "add", id: "next", node: { agent: "next", team: "t", role: "dev" } }]);
    await runWorker(store, { pollMs: 20 });
    // m을 멈추고 같은 이름으로 새 세션을 등록한다
    editMembers(store, (members) => void delete members["m"]);
    const fresh = updateMember(store, "m", { team: "t", roles: ["dev"] });
    expect(fresh.session).not.toBe(old);
    expect(() => claimNext(store, { member: { name: "m", session: old } })).toThrow(/no longer registered/);
    const t = claimNext(store, { member: { name: "m", session: fresh.session } })!;
    expect(t.id).toBe("next");
    // 이전 세션의 배정 회수는 새 세션의 배정을 건드리지 않는다
    transition(store, { type: "revoke", session: old, reason: "old session gone" });
    expect(deriveState(store.events()).nodes.get("next")).toMatchObject({ status: "claimed", claimToken: t.claim });
    expect(status("edit")).toBe("ready");
  });

  it("refuses to finish a member assignment recorded by an older msh (its workspace is unknown)", async () => {
    const { claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    store.withLock(() => {
      // 예전 형식: workspace 필드가 없는 멤버 배정
      transition(store, { type: "revoke", ids: ["edit"], reason: "test" });
      store.append({ type: "claim", id: "edit", token: "old", by: "m" } as never);
    });
    expect(claim).not.toBe("old");
    const n = store.events().length;
    expect(() => completeAgent(store, "edit", { claim: "old", summary: "done" })).toThrow(/older msh.*msh release edit/s);
    expect(store.events().length).toBe(n);
    expect(status("edit")).toBe("claimed");
  });

  it("applies the worktree recorded with the claim, without looking up members.json", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" }, { register: false });
    expect(deriveState(store.events()).nodes.get("edit")).toMatchObject({ claimWorkspace: worktree });
    writeFileSync(join(worktree, "new.txt"), "from m\n");
    expect(completeAgent(store, "edit", { claim, summary: "done" })).toEqual({});
    expect(readFileSync(join(root, "new.txt"), "utf8")).toBe("from m\n");
  });

  it("fails the node without touching the main tree when the changes conflict", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    writeFileSync(join(worktree, "a.txt"), "one\nmine\n");
    writeFileSync(join(root, "a.txt"), "one\ntheirs\n");
    const r = completeAgent(store, "edit", { claim, summary: "done" });
    expect(r.failed).toMatch(/could not apply m's changes/);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\ntheirs\n");
    expect(status("edit")).toBe("failed");
  });

  it("does not apply a member's current work when the lead finishes an older node", async () => {
    const { worktree, claim } = await setup({ agent: "edit", team: "t", role: "dev" });
    failAgent(store, "edit", { claim, reason: "gave up" });
    patchGraph(store, [{ op: "add", id: "next", node: { agent: "next", team: "t", role: "dev" } }]);
    await runWorker(store, { pollMs: 20 });
    const next = claimNext(store, { member: hire({ name: "m", team: "t", roles: ["dev"] }) })!;
    writeFileSync(join(worktree, "a.txt"), "one\nfor next\n");
    completeAgent(store, "edit", { takeover: true, planId: currentPlan(store.events())!.id, summary: "by hand" });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\n");
    expect(deriveState(store.events()).nodes.get("next")).toMatchObject({ status: "claimed", claimToken: next.claim });
    completeAgent(store, "next", { claim: next.claim!, summary: "done" });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\nfor next\n");
  });
});

describe("random command sequences (model check)", () => {
  /** 작은 시드 고정 난수 (mulberry32). */
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it("never lets a stale or foreign token change a node, over many random interleavings", async () => {
    const ids = ["a", "b", "c", "d"];
    const graph: GraphSpec = { version: 1, nodes: Object.fromEntries(ids.map((id) => [id, { agent: `do ${id}` }])) };
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed);
      const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "mshr-model-"));
      store = Store.init(root);
      store.append({ type: "plan", graph });
      await runWorker(store, { pollMs: 5 });
      const tokens: string[] = ["never-issued"];
      for (let step = 0; step < 120; step++) {
        const before = deriveState(store.events());
        const id = pick(ids);
        const ns = before.nodes.get(id)!;
        const current = ns.status === "claimed" ? ns.claimToken : undefined;
        const op = pick(["claim", "done", "fail", "revoke", "takeover", "rerun", "worker"] as const);
        const token = pick(tokens);
        let ok = true;
        try {
          if (op === "claim") {
            const t = claimNext(store, { only: id });
            if (t) tokens.push(t.claim!);
            ok = t !== null;
            expect(ok).toBe(ns.status === "ready");
          } else if (op === "done") completeAgent(store, id, { claim: token, summary: `by ${token.slice(0, 6)}` });
          else if (op === "fail") failAgent(store, id, { claim: token, reason: "x" });
          else if (op === "revoke") transition(store, { type: "revoke", ids: [id], reason: "test" });
          else if (op === "takeover") tokens.push(takeover(store, id, currentPlan(store.events())!.id));
          else if (op === "rerun") patchGraph(store, [{ op: "rerun", id }]);
          else await runWorker(store, { pollMs: 5 });
        } catch (e) {
          if (!(e instanceof Refusal)) throw e;
          ok = false;
        }
        const after = deriveState(store.events()).nodes.get(id)!;
        if (op === "done" || op === "fail") {
          // 받아들여지는 것은 지금 배정의 token뿐이고, 거절되면 아무것도 바뀌지 않는다
          expect(ok).toBe(token === current);
          if (ok) expect(after.status).toBe(op === "done" ? "succeeded" : "failed");
          else expect(after.status).toBe(ns.status);
        }
        if (op === "takeover") expect(ok).toBe(["ready", "failed", "claimed"].includes(ns.status));
        if (op === "revoke" && ns.status === "claimed") expect(after.status).toBe("ready");
        // 배정이 바뀌면 이전 token은 다시 쓸 수 없다
        if (current && after.claimToken !== current) expect(after.status === "claimed" ? after.claimToken : undefined).not.toBe(current);
      }
    }
  });

  it("hands each ready node to exactly one of several processes claiming at once", async () => {
    const many: GraphSpec = { version: 1, nodes: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`n${i}`, { agent: `task ${i}` }])) };
    store.append({ type: "plan", graph: many });
    await runWorker(store, { pollMs: 5 });
    const dist = join(SRC, "..", "dist", "index.js");
    if (!existsSync(dist)) return; // 빌드 전에는 건너뛴다 (pnpm test는 빌드 뒤에 돈다)
    const script = `import { Store, claimNext } from ${JSON.stringify(dist)};
const store = new Store(${JSON.stringify(root)}); const got = [];
for (;;) { const t = claimNext(store); if (!t) break; got.push(t.id); }
console.log(JSON.stringify(got));`;
    const runs = await Promise.all(
      Array.from({ length: 4 }, () =>
        new Promise<string[]>((res, rej) => {
          const p = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
          let out = "";
          p.stdout.on("data", (d) => (out += d));
          p.on("close", (code) => (code === 0 ? res(JSON.parse(out)) : rej(new Error(`exit ${code}`))));
        }),
      ),
    );
    const all = runs.flat();
    expect(all.length).toBe(30);
    expect(new Set(all).size).toBe(30);
    expect(store.events().filter((e) => e.type === "claim")).toHaveLength(30);
  });
});

describe("graph lock", () => {
  const lockDir = () => join(store.dir, "graph.lock");
  const plant = (owner: object, ageMs = 0) => {
    mkdirSync(lockDir());
    writeFileSync(join(lockDir(), "owner.json"), JSON.stringify(owner));
    if (ageMs) {
      const t = new Date(Date.now() - ageMs);
      utimesSync(lockDir(), t, t);
    }
  };
  const ownerId = () => JSON.parse(readFileSync(join(lockDir(), "owner.json"), "utf8")).id;

  it("never takes a lock from a live owner, however old it is", () => {
    plant({ pid: process.ppid, host: hostname(), id: "live" }, 60 * 60_000);
    expect(() => store.withLock(() => 1, { timeoutMs: 100 })).toThrow(/held by pid .* run msh unlock/);
    expect(ownerId()).toBe("live");
  });

  it("never takes a lock held on another host (shared file systems are not supported)", () => {
    plant({ pid: 1, host: "some-other-host", id: "remote" }, 60 * 60_000);
    expect(() => store.withLock(() => 1, { timeoutMs: 100 })).toThrow(/some-other-host/);
    expect(ownerId()).toBe("remote");
    expect(store.unlock()).toBe("pid 1 on some-other-host");
    expect(store.withLock(() => 2, { timeoutMs: 100 })).toBe(2);
  });

  it.runIf(process.platform === "linux")("never takes a lock held inside another PID namespace, where the same host name hides a live owner", () => {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    plant({ pid: dead, host: hostname(), pidNs: "pid:[1]", id: "sandboxed" });
    expect(() => store.withLock(() => 1, { timeoutMs: 100 })).toThrow(/could not lock/);
    expect(ownerId()).toBe("sandboxed");
    expect(store.unlock()).toContain(`pid ${dead}`);
  });

  it("reclaims a lock whose owner process is gone, and an ownerless one only once it is old", () => {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    plant({ pid: dead, host: hostname(), id: "dead" });
    expect(store.withLock(() => JSON.parse(readFileSync(join(lockDir(), "owner.json"), "utf8")).pid, { timeoutMs: 1000 })).toBe(process.pid);
    expect(existsSync(lockDir())).toBe(false);
    // 소유자 기록 없는 잠금(이 버전은 만들지 않는다)은 오래됐을 때만
    mkdirSync(lockDir());
    writeFileSync(join(lockDir(), "something"), "");
    expect(() => store.withLock(() => 1, { timeoutMs: 50 })).toThrow(/could not lock/);
    const t = new Date(Date.now() - 60_000);
    utimesSync(lockDir(), t, t);
    expect(store.withLock(() => 1, { timeoutMs: 1000 })).toBe(1);
  });

  it("msh unlock refuses a lock that a live process holds or that was just taken", () => {
    plant({ pid: process.ppid, host: hostname(), id: "live" }, 60 * 60_000);
    expect(() => store.unlock()).toThrow(/still running; nothing removed/);
    expect(ownerId()).toBe("live");
    rmSync(lockDir(), { recursive: true });
    mkdirSync(lockDir()); // 소유자 기록 없는 잠금 (예전 버전이 막 잡은 것)
    expect(() => store.unlock()).toThrow(/just created/);
    expect(existsSync(lockDir())).toBe(true);
    const t = new Date(Date.now() - 60_000);
    utimesSync(lockDir(), t, t);
    expect(store.unlock()).toBe("unknown owner");
    expect(existsSync(lockDir())).toBe(false);
  });

  it("removes a dead lock only through its own reclaim lock, so a late reclaimer cannot remove a newer one", () => {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    // 다른 프로세스가 죽은 잠금 "dead"를 회수하는 중이다 (오래 멈춰 있어도 살아 있으면 기다린다)
    const sub = `${lockDir()}.reclaim-dead`;
    mkdirSync(sub);
    writeFileSync(join(sub, "owner.json"), JSON.stringify({ pid: process.ppid, host: hostname(), id: "paused" }));
    const t = new Date(Date.now() - 60 * 60_000);
    utimesSync(sub, t, t);
    plant({ pid: dead, host: hostname(), id: "dead" });
    expect(() => store.withLock(() => 1, { timeoutMs: 100 })).toThrow(/could not lock/);
    expect(() => store.unlock()).toThrow(/try again/);
    expect(ownerId()).toBe("dead");
    expect(JSON.parse(readFileSync(join(sub, "owner.json"), "utf8")).id).toBe("paused");
    // 그 회수자가 죽었으면 한 단계 아래에서 치우고 이어 간다
    writeFileSync(join(sub, "owner.json"), JSON.stringify({ pid: dead, host: hostname(), id: "paused" }));
    expect(store.withLock(() => 2, { timeoutMs: 1000 })).toBe(2);
    // 살아 있는 새 소유자의 잠금은 남은 회수 잠금과 상관없이 그대로다
    plant({ pid: process.ppid, host: hostname(), id: "new" });
    rmSync(sub, { recursive: true, force: true });
    mkdirSync(sub);
    writeFileSync(join(sub, "owner.json"), JSON.stringify({ pid: dead, host: hostname(), id: "late" }));
    expect(() => store.withLock(() => 3, { timeoutMs: 100 })).toThrow(/could not lock/);
    expect(ownerId()).toBe("new");
  });

  it("releases only its own lock, and nests inside one process", () => {
    store.withLock(() => {
      expect(store.withLock(() => 2, { timeoutMs: 50 })).toBe(2);
      writeFileSync(join(lockDir(), "owner.json"), JSON.stringify({ pid: process.ppid, host: hostname(), id: "someone-else" }));
    });
    expect(existsSync(lockDir())).toBe(true);
  });
});

describe("correcting optional failures", () => {
  const graph: GraphSpec = { version: 1, nodes: {
    a: { agent: "check", optional: true },
    b: { run: 'cat "$MSHR_UPSTREAM"', needs: ["a"], inputs: [] },
    c: { agent: "review", needs: ["b"] },
    independent: { agent: "keep this claim" },
  } };
  const state = () => deriveState(store.events());

  it("keys the report by the failure reason, including across resets", async () => {
    store.append({ type: "plan", graph });
    for (const reason of ["network", "syntax", "syntax"]) {
      store.append({ type: "reset" });
      await runWorker(store);
      failAgent(store, "a", { claim: claimNext(store, { only: "a" })!.claim!, reason });
      await runWorker(store);
      expect(state().nodes.get("b")!.summary).toContain(reason);
    }
    expect(status("b")).toBe("cached");
  });

  it("invalidates the whole affected branch on takeover, including a claim", async () => {
    store.append({ type: "plan", graph });
    await runWorker(store);
    const independent = claimNext(store, { only: "independent" })!;
    failAgent(store, "a", { claim: claimNext(store, { only: "a" })!.claim!, reason: "network" });
    await runWorker(store);
    const old = claimNext(store, { only: "c" })!;
    const rev = state().rev;
    completeAgent(store, "a", { takeover: true, planId: state().planId!, summary: "resolved" });
    expect(state().rev).toBeGreaterThan(rev);
    expect(status("b")).toBe("pending");
    expect(() => completeAgent(store, "c", { claim: old.claim! })).toThrow(Refusal);
    await runWorker(store);
    expect(state().nodes.get("b")!.summary).toContain("resolved");
    expect(status("c")).toBe("ready");
    completeAgent(store, "independent", { claim: independent.claim! });
  });
});
