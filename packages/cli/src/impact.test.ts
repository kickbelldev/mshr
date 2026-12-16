import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { tempDir } from "./testdir.js";

let root: string;
beforeEach(() => { root = tempDir("mshr-impact-"); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each(["../dist/index.js", "../../../plugin/lib/msh.mjs"])("previews edits without writing graph or session files via %s", entry => {
  const cli = fileURLToPath(new URL(entry, import.meta.url));
  const state = join(root, "state");
  const call = (...args: string[]) => execFileSync(process.execPath, [cli, "-C", root, ...args], {
    cwd: root, encoding: "utf8", env: { ...process.env, MSHR_STATE_DIR: state, MSHR_SESSION: "preview" },
  });
  writeFileSync(join(root, "add.yaml"), "- { op: add, id: a, node: { agent: work } }\n");
  const dry = JSON.parse(call("patch", "add.yaml", "--dry-run", "--json"));
  expect(dry).toMatchObject({ affected: ["a"], reset: ["a"], unchanged: [] });
  expect(existsSync(join(root, ".mshr"))).toBe(false);
  expect(existsSync(state)).toBe(false);

  call("patch", "add.yaml");
  rmSync(state, { recursive: true, force: true });
  const journal = join(root, ".mshr/events.jsonl");
  const snapshot = join(root, ".mshr/graph.json");
  const before = [readFileSync(journal), readFileSync(snapshot)];
  writeFileSync(join(root, "rerun.yaml"), "- { op: rerun, id: a }\n");
  const impact = call("impact", "--rerun", "a", "--json");
  expect(JSON.parse(impact)).toMatchObject({ affected: ["a"], force: ["a"], released: [] });
  expect(call("patch", "rerun.yaml", "--dry-run", "--json")).toBe(impact);
  expect(call("impact", "--rerun", "a")).toContain("force rerun: a");
  expect([readFileSync(journal), readFileSync(snapshot)]).toEqual(before);
  expect(existsSync(state)).toBe(false);
});
