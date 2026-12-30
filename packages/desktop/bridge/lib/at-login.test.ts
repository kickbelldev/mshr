import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { atLogin } from "./at-login.js";

let home: string, file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mshr-login-"));
  file = join(home, "Library/LaunchAgents/dev.mshr.desktop.backbone.plist");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const mac = () => ({ platform: "darwin", home });
const usual = () => join(home, ".local/state/mshr");

it("asks macOS to start the app without a window at login, only while that is wanted", () => {
  const wake = atLogin("/Apps/R&D/mshr.app/Contents/MacOS/mshr-desktop", usual(), mac());
  wake(false);
  expect(existsSync(file)).toBe(false);
  wake(true);
  expect(readFileSync(file, "utf8")).toContain("<array><string>/Apps/R&amp;D/mshr.app/Contents/MacOS/mshr-desktop</string><string>--backbone</string></array>");
  wake(false);
  expect(existsSync(file)).toBe(false);
});

it("points to the app that is running now, and takes away what an earlier one left", () => {
  atLogin("/old", usual(), mac())(true);
  atLogin("/new", usual(), mac())(true);
  expect(readFileSync(file, "utf8")).toContain("<string>/new</string>");
  atLogin("/new", usual(), mac())(false);
  expect(existsSync(file)).toBe(false);
});

it("comes back to the state folder the app was using, each with a file of its own", () => {
  atLogin("/app", usual(), mac())(true);
  const before = readFileSync(file, "utf8");
  expect(before).not.toContain("MSHR_STATE_DIR");
  const trial = atLogin("/trial", "/tmp/my state", mac());
  trial(true);
  const other = readdirSync(dirname(file)).find((name) => name !== basename(file))!;
  const text = readFileSync(join(dirname(file), other), "utf8");
  expect(text).toContain(`<key>Label</key><string>${other.replace(".plist", "")}</string>`);
  expect(text).toContain("<key>MSHR_STATE_DIR</key><string>/tmp/my state</string>");
  trial(false);
  expect(readdirSync(dirname(file))).toEqual([basename(file)]);
  expect(readFileSync(file, "utf8")).toBe(before);
});

it("does nothing on other systems", () => {
  atLogin("/app", usual(), { platform: "linux", home })(true);
  expect(existsSync(file)).toBe(false);
});
