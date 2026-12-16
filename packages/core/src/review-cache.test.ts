import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { explainNode } from "./explain.js";
import { expandReviews } from "./graph.js";
import { keyMaterial } from "./hash.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";

let root: string;
let store: Store;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
const state = () => deriveState(store.events());
const id = "impl-review";
const why = () => explainNode(store, state(), id).now;
const write = (name: string, value: string) => writeFileSync(join(root, name), value);
const plan = () => store.append({ type: "plan", graph: expandReviews({
  version: 1, nodes: { impl: { agent: "update the file", review: "quality" } },
}) });
const finish = (node: string) => completeAgent(store, node, { claim: claimNext(store, { only: node })!.claim!, summary: "done" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-review-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function initGit() {
  git("init", "-q");
  write("src", "base");
  git("add", "src");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
}

async function readyReview() {
  plan();
  await runWorker(store);
  finish("impl");
  await runWorker(store);
}

it.each([
  { kind: "unstaged", edit: () => write("src", "changed") },
  { kind: "staged", prepare: () => write("src", "changed"), edit: () => git("add", "src") },
  { kind: "untracked", edit: () => write("new\nfile", "untracked") },
  { kind: "modified untracked", prepare: () => write("new\nfile", "untracked"), edit: () => write("new\nfile", "new bytes") },
  { kind: "deleted", edit: () => rmSync(join(root, "src")) },
])("invalidates a review on a $kind change despite the same implementation summary", async ({ prepare, edit }) => {
  initGit();
  prepare?.();
  await readyReview();
  finish(id);
  expect(why().upToDate).toBe(true);
  edit();
  expect(why().reasons).toContain("the Git review target changed");
  store.append({ type: "reset" });
  await runWorker(store);
  expect(state().nodes.get("impl")!.status).toBe("cached");
  expect(state().nodes.get(id)!.status).toBe("ready");
  finish(id);
  expect(why().upToDate).toBe(true);
  store.append({ type: "reset" });
  await runWorker(store);
  expect(state().nodes.get(id)!.status).toBe("cached");
});

it("does not publish a verdict under a target that changed while the review was outstanding", async () => {
  initGit();
  await readyReview();
  write("src", "changed after dispatch");
  finish(id);
  write("src", "base");
  expect(why().upToDate).toBe(false);
  expect(store.cacheGet(state().nodes.get(id)!.key!)).toBeNull();
});

it("runs reviews without a Git baseline every time and explains the scheduler decision", async () => {
  await readyReview();
  finish(id);
  expect(why().reasons).toContain("the Git review target could not be fingerprinted");
  store.append({ type: "reset" });
  await runWorker(store);
  expect(state().nodes.get(id)!.status).toBe("ready");
  expect(store.cacheGet(state().nodes.get(id)!.key!)).toBeNull();
});

it("reads the linked worktree's own index and files", () => {
  initGit();
  const linked = join(root, ".mshr", "linked");
  git("worktree", "add", "--detach", linked, "HEAD");
  const target = (dir: string) => keyMaterial(dir, { agent: "review", reviewOf: "impl" }, {}).reviewTarget;
  const before = target(root);
  expect(before).toMatch(/^[0-9a-f]{64}$/);
  expect(target(linked)).toBe(before);
  writeFileSync(join(linked, "src"), "different worktree");
  expect(target(linked)).not.toBe(before);
  expect(target(root)).toBe(before);
});

it("distinguishes intent-to-add from a staged empty file and declines hidden index changes", () => {
  initGit();
  const target = () => keyMaterial(root, { agent: "review", reviewOf: "impl" }, {}).reviewTarget;
  write("empty", "");
  git("add", "-N", "empty");
  const intent = target();
  expect(intent).toMatch(/^[0-9a-f]{64}$/);
  git("add", "empty");
  expect(target()).not.toBe(intent);
  git("update-index", "--assume-unchanged", "src");
  expect(target()).toBeNull();
  git("update-index", "--no-assume-unchanged", "src");
  git("update-index", "--skip-worktree", "src");
  expect(target()).toBeNull();
});

it.each(["shared", "worktree"] as const)("uses only shared Git verdicts for a %s headless reviewer", async (isolation) => {
  initGit();
  vi.stubEnv("MSHR_WORKTREES", join(root, ".mshr", "worktrees"));
  try {
    function headlessPlan(workspace: "shared" | "worktree") {
      store.append({ type: "plan", graph: {
        version: 1, org: { isolation: workspace }, runners: { checker: "echo accepted" },
        nodes: {
          impl: { run: "echo done", inputs: [] },
          [id]: { agent: "review", reviewOf: "impl", needs: ["impl"], runner: "checker" },
        },
      } });
    }
    headlessPlan("shared");
    await runWorker(store);
    expect(state().nodes.get(id)!.status).toBe("succeeded");
    headlessPlan(isolation);
    await runWorker(store);
    expect(state().nodes.get(id)!.status).toBe(isolation === "shared" ? "cached" : "succeeded");
    if (isolation === "worktree") {
      expect(why().reasons.join(" ")).toContain("isolated worktree");
      expect(store.cacheGet(state().nodes.get(id)!.key!)).toBeNull();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("does not cache approval of a different version of a Git-ignored declared artifact", async () => {
  initGit();
  write(".gitignore", "result.bin\n");
  write("result.bin", "bad");
  store.append({ type: "plan", graph: expandReviews({
    version: 1, nodes: { impl: { agent: "build", outputs: ["result.bin"], review: "quality" } },
  }) });
  await runWorker(store);
  finish("impl");
  await runWorker(store);
  write("result.bin", "good");
  finish(id);
  write("result.bin", "bad");
  store.append({ type: "reset" });
  await runWorker(store);
  expect(state().nodes.get("impl")!.status).toBe("cached");
  expect(state().nodes.get(id)!.status).toBe("ready");
  finish(id);
  expect(why().upToDate).toBe(true);
  write("result.bin", "changed");
  expect(why().upToDate).toBe(false);
});
