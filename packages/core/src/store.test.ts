import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "./store.js";
import { snapshotCommit } from "./worktree.js";

describe("git ignores the state directory", () => {
  let root: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const ignoreFile = () => join(root, ".mshr", ".gitignore");
  const plan = (store: Store) => store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "true" } } } });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mshr-store-"));
    git("init", "-q");
    writeFileSync(join(root, "a.txt"), "one\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each([null, "side"])("keeps logs and cache of graph %s out of git add -A", (name) => {
    Store.init(root);
    const store = new Store(root, name);
    plan(store);
    writeFileSync(store.logPath("a"), "TOKEN=secret\n");
    git("add", "-A");
    expect(git("ls-files")).toBe("a.txt");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("A  a.txt");
  });

  it("adds the ignore file to a state directory from an older msh on the next plan", () => {
    const store = Store.init(root);
    rmSync(ignoreFile());
    plan(store);
    expect(readFileSync(ignoreFile(), "utf8")).toBe("*\n");
  });

  it("keeps an ignore file the user edited", () => {
    const store = Store.init(root);
    writeFileSync(ignoreFile(), "runs/\n");
    Store.init(root);
    plan(store);
    expect(readFileSync(ignoreFile(), "utf8")).toBe("runs/\n");
  });

  it("still snapshots the project without the state directory", () => {
    const commit = snapshotCommit(Store.init(root));
    expect(git("ls-tree", "-r", "--name-only", commit)).toBe("a.txt");
  });
});
