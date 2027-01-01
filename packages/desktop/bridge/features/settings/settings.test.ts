import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listProjects, saveProject } from "@mshr/project";
import { adoptOldSettings, forgetProject, setSetting, settingsDesk, settingsHere } from "./settings.js";

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "mshr-app-settings-"));
  vi.stubEnv("MSHR_STATE_DIR", base);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});
const old = (file: string, value: unknown) => {
  mkdirSync(join(base, "desktop"), { recursive: true });
  writeFileSync(join(base, "desktop", file), JSON.stringify(value));
};

/** 적은 것은 src/features/settings/wire.rs의 시험이 읽는다. */
it("sends what each place chose and what to use there", async () => {
  const placed = [{ id: "shop", dir: join(base, "shop") }];
  setSetting(placed, { project: null, name: "language", value: "ko" });
  setSetting(placed, { project: null, name: "apart", value: false });
  setSetting(placed, { project: "shop", name: "apart", value: true });
  setSetting(placed, { project: "shop", name: "confirm", value: false });
  setSetting(placed, { project: "gone", name: "review", value: false });
  const desk = settingsDesk(placed);
  expect(desk.projects.shop).toEqual({ chosen: { apart: true, confirm: false }, now: { language: "ko", apart: true, review: true, confirm: false } });
  expect([settingsHere(placed[0]), settingsHere()].map(({ confirm }) => confirm)).toEqual([false, true]);
  await expect(JSON.stringify(desk, null, 1) + "\n").toMatchFileSnapshot("settings.fixture.json");
});

it("carries over what older versions kept in two files, once", () => {
  old("settings.json", { language: "ja" });
  old("drafts.json", { agent: "codex", apart: false, review: true, drafts: {} });
  adoptOldSettings();
  expect(settingsDesk([]).all).toEqual({ chosen: { language: "ja", apart: false }, now: { language: "ja", apart: false, review: true, confirm: true } });
  setSetting([], { project: null, name: "apart", value: true });
  adoptOldSettings();
  expect(settingsDesk([]).all.chosen).toEqual({ language: "ja", apart: true });
  expect(JSON.parse(readFileSync(join(base, "desktop/drafts.json"), "utf8"))).toMatchObject({ agent: "codex" });
});

it("starts from the initial values where nothing was kept", () => {
  old("settings.json", null);
  adoptOldSettings();
  expect(settingsDesk([]).all).toEqual({ chosen: {}, now: { language: null, apart: "auto", review: true, confirm: true } });
});

it("removes a project together with its settings", () => {
  const project = saveProject({ name: "shop", folders: [] })!;
  setSetting([project], { project: project.id, name: "apart", value: false });
  forgetProject([project], project.id);
  expect(listProjects()).toEqual([]);
  expect(() => readFileSync(join(project.dir, "settings.json"))).toThrow();
});
