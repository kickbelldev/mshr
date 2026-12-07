import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runningPlugin } from "./plugin-root.js";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mshr-plugin-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const script = () => pathToFileURL(join(dir, "lib", "msh.mjs")).href;

describe("runningPlugin", () => {
  it("finds the plugin from the location of the running msh", () => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "mshr" }));
    expect(runningPlugin(script())).toEqual({ root: dir, name: "mshr" });
  });

  it("is undefined for an msh outside a plugin, or a manifest without a name", () => {
    expect(runningPlugin(script())).toBeUndefined();
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), "{}");
    expect(runningPlugin(script())).toBeUndefined();
  });

  it("is undefined for the npm build of msh", () => {
    expect(runningPlugin()).toBeUndefined();
  });

  it("is the repository's plugin folder for the bundled msh", () => {
    const root = new URL("../../../plugin/", import.meta.url);
    expect(runningPlugin(new URL("lib/msh.mjs", root).href)?.name).toBe("mshr");
  });
});
