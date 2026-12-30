import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { atLogin } from "./at-login.js";

let home: string, file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mshr-login-"));
  file = join(home, "Library/LaunchAgents/dev.mshr.desktop.backbone.plist");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const mac = (env = {}) => ({ platform: "darwin", env, home });

it("asks macOS to start the app without a window at login, only while that is wanted", () => {
  const wake = atLogin("/Apps/R&D/mshr.app/Contents/MacOS/mshr-desktop", "/log", mac());
  wake(false);
  expect(existsSync(file)).toBe(false);
  wake(true);
  expect(readFileSync(file, "utf8")).toContain("<array><string>/Apps/R&amp;D/mshr.app/Contents/MacOS/mshr-desktop</string><string>--backbone</string></array>");
  wake(false);
  expect(existsSync(file)).toBe(false);
});

it("points to the app that is running now, and takes away what an earlier one left", () => {
  atLogin("/old", "/log", mac())(true);
  atLogin("/new", "/log", mac())(true);
  expect(readFileSync(file, "utf8")).toContain("<string>/new</string>");
  atLogin("/new", "/log", mac())(false);
  expect(existsSync(file)).toBe(false);
});

it("leaves the file alone when it would look at another state folder, and on other systems", () => {
  atLogin("/app", "/log", mac())(true);
  writeFileSync(file, "mine");
  for (const how of [mac({ MSHR_STATE_DIR: "/tmp/trial" }), mac({ XDG_STATE_HOME: "/tmp/state" }), { ...mac(), platform: "linux" }]) {
    for (const wanted of [true, false]) atLogin("/app", "/log", how)(wanted);
  }
  expect(readFileSync(file, "utf8")).toBe("mine");
});
