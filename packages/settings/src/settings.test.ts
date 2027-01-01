import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { choose, chosenIn, dropChoices, hasChoices, settingsOf } from "./settings.js";

let base: string, shop: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "mshr-settings-"));
  shop = join(base, "shop");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const text = () => JSON.parse(readFileSync(join(base, "settings.json"), "utf8")) as unknown;

it("uses the later layer, then the earlier one, then the initial value", () => {
  expect(settingsOf(base, shop)).toEqual({ language: null, apart: "auto", review: true, confirm: true });
  choose(base, "apart", false);
  choose(base, "review", false);
  choose(shop, "apart", true);
  expect([settingsOf(base), settingsOf(base, shop)]).toMatchObject([{ apart: false, review: false }, { apart: true, review: false }]);
  expect([chosenIn(base), chosenIn(shop)]).toEqual([{ apart: false, review: false }, { apart: true }]);
  // 되돌리면 다시 아래층을 따른다.
  choose(shop, "apart", null);
  expect([settingsOf(base, shop).apart, chosenIn(shop), hasChoices(shop)]).toEqual([false, {}, true]);
  dropChoices(shop);
  expect(hasChoices(shop)).toBe(false);
});

it("reads the language from the first layer only", () => {
  choose(base, "language", "ko");
  choose(shop, "language", "ja");
  expect(settingsOf(base, shop).language).toBe("ko");
});

it("changes one setting and leaves the rest, also what it does not know", () => {
  writeFileSync(join(base, "settings.json"), JSON.stringify({ language: "ko", later: { a: 1 } }));
  choose(base, "language", "ja");
  choose(base, "review", false);
  expect(text()).toEqual({ language: "ja", later: { a: 1 }, review: false });
  choose(base, "language", null);
  expect(text()).toEqual({ later: { a: 1 }, review: false });
});

it("skips values it cannot use, and refuses to write them", () => {
  writeFileSync(join(base, "settings.json"), JSON.stringify({ apart: "no", language: 3, review: false, confirm: true }));
  expect(settingsOf(base)).toEqual({ language: null, apart: "auto", review: false, confirm: true });
  expect(() => choose(base, "apart", "no")).toThrow("not a value");
  expect(() => choose(base, "constructor", true)).toThrow("no setting");
  writeFileSync(join(base, "settings.json"), "{");
  expect(settingsOf(base)).toMatchObject({ apart: "auto", review: true, confirm: true });
  expect(existsSync(shop)).toBe(false);
});
