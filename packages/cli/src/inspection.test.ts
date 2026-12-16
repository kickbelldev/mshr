import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { tempDir } from "./testdir.js";

let root: string;
beforeEach(() => { root = tempDir("mshr-inspect-"); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("inspects one pinned graph through the CLI and both bundles without session or graph writes", () => {
  const state = join(root, "state");
  const env = { ...process.env, MSHR_SESSION: "handoff", MSHR_STATE_DIR: state, MSHR_GRAPH: "other" };
  const call = (file: string, ...args: string[]) => execFileSync(process.execPath, [file, "-C", root, "-g", "release", ...args], { encoding: "utf8", env });
  const [cli, ...bundles] = ["../dist/index.js", "../../../plugin/lib/msh.mjs", "../../../plugin-antigravity/lib/msh.mjs"]
    .map(entry => fileURLToPath(new URL(entry, import.meta.url)));
  writeFileSync(join(root, "mshr.yaml"), 'version: 1\nnodes:\n  task: { run: "echo hi", inputs: ["no-files/**"] }\n');
  call(cli!, "plan");
  rmSync(state, { recursive: true, force: true });
  const before = readdirSync(root, { recursive: true });
  for (const command of ["resume", "doctor"]) {
    const report = JSON.parse(call(cli!, command, "--json"));
    expect(report).toMatchObject({ root, graph: "release" });
    if (command === "doctor") expect(report.warnings[0].code).toBe("empty-inputs");
    else expect(report.next[0].command).toContain("-g release run");
    for (const entry of bundles) expect(JSON.parse(call(entry, command, "--json"))).toEqual(report);
  }
  expect(existsSync(state)).toBe(false);
  expect(readdirSync(root, { recursive: true })).toEqual(before);
});

it("rejects preview flags on mutating commands that cannot preview", () => {
  const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  for (const args of [["add", "x", "--run", "true", "--dry-run"], ["init", "--rerun", "x"]]) {
    const result = spawnSync(process.execPath, [cli, "-C", root, ...args], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(existsSync(join(root, ".mshr"))).toBe(false);
  }
});
