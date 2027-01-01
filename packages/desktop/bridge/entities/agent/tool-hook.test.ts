import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { hookCommand, toolHooks } from "./tool-hook.js";

let bin: string;
beforeEach(() => { bin = mkdtempSync(join(tmpdir(), "mshr-hook-")); });
afterEach(() => rmSync(bin, { recursive: true, force: true }));

/** hooks/list에 이렇게 답하는 가짜 codex */
const codex = (hooks: string) => {
  writeFileSync(join(bin, "codex"), `#!${process.execPath}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  console.log("a line that is not JSON");
  if (id) console.log(JSON.stringify({ id, result: method === "hooks/list" ? { data: [{ hooks: ${hooks} }] } : {} }));
});
`);
  chmodSync(join(bin, "codex"), 0o755);
  return { PATH: [bin, process.env.PATH].join(delimiter) };
};

it("lets Codex trust only the app's own hook", async () => {
  const command = hookCommand(["node", "ask"]);
  const ours = { key: "/<session-flags>/config.toml:permission_request:0:0", command, source: "sessionFlags", currentHash: "sha256:1" };
  const env = codex(JSON.stringify([{ ...ours, source: "project", currentHash: "sha256:other" }, ours]));
  const { claude, codex: given } = await toolHooks(command, env);
  expect(JSON.parse(claude!).hooks.PermissionRequest).toMatchObject([{ matcher: "mcp__.*", hooks: [{ command }] }]);
  expect(given).toContain(`state={"${ours.key}"={trusted_hash="sha256:1"}}`);
});

it("goes without the hook when Codex is missing or does not know it", async () => {
  expect(await toolHooks("ask", codex("[]"))).not.toHaveProperty("codex");
  expect(await toolHooks("ask", { PATH: "/nowhere" })).not.toHaveProperty("codex");
});

it("runs a program whose path has spaces and quotes", () => {
  expect(execFileSync("/bin/sh", ["-c", hookCommand(["echo", "/My App's/$HOME"])], { encoding: "utf8" })).toBe("/My App's/$HOME\n");
});
