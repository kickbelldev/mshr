import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { endTurn, listSchedules, placeOfWork, saveProject, saveSchedule, takeTurn, type Work } from "@mshr/project";
import type { App } from "../../app.js";
import { Backbone } from "../../backbone.js";
import type { Lead, Leads } from "../../entities/lead/leads.js";
import { Here } from "../../here.js";
import { Login } from "../../lib/env.js";
import { BOOKS, speakIn } from "../../lib/words.js";
import { startDue } from "./due.js";
import { schedulesFeature, type SchedulesOutput } from "./index.js";
import { calendar, draftOf, labelOf, nextLabel, timeIn, timingOf, whenIn, type Draft } from "./times.js";

const at = (text: string) => new Date(text).getTime();
/** 수요일 */
const NOON = at("2026-12-30T12:00+09:00");
const draft = (change: Partial<Draft>): Draft => ({ every: "week", day: "2026-12-31", days: [1, 2, 3, 4, 5], time: "09:00", ...change });
/** Intl은 시각의 AM 앞에 좁은 빈칸을 넣는다. */
const plain = (text: string) => text.replace(/\s/g, " ");

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-app-schedules-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
  vi.stubEnv("TZ", "Asia/Seoul");
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
});
afterEach(() => {
  speakIn("en");
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("reads the times people write", () => {
  const read = { "9": "09:00", "9:30": "09:30", "0930": "09:30", "930": "09:30", " 21.05 ": "21:05", "9pm": "21:00", "12 AM": "00:00", "12:15 p.m.": "12:15", "０９：００": "09:00", "24:00": undefined, "9:60": undefined, "13pm": undefined, soon: undefined, "": undefined };
  expect(Object.fromEntries(Object.keys(read).map((text) => [text, timeIn(text)]))).toEqual(read);
});

it("says when it runs, in the words of the app", () => {
  const label = (change: Partial<Draft>) => plain(labelOf(whenIn(draft(change), NOON), NOON));
  expect([label({}), label({ days: [6, 0] }), label({ days: [0, 1, 2, 3, 4, 5, 6] }), label({ days: [3, 1] }), label({ every: "hour" }), label({ every: "once" }), label({ every: "once", day: "2027-01-08", time: "21:30" })])
    .toEqual(["Weekdays at 9:00 AM", "Weekends at 9:00 AM", "Every day at 9:00 AM", "Mon, Wed at 9:00 AM", "Every hour", "Tomorrow at 9:00 AM", "Fri, Jan 8 at 9:30 PM"]);
  expect([nextLabel(at("2026-12-30T18:00+09:00"), NOON).short, nextLabel(at("2026-12-31T09:00+09:00"), NOON).short].map(plain)).toEqual(["6:00 PM", "Tomorrow"]);
  for (const language of Object.keys(BOOKS)) {
    speakIn(language);
    expect(calendar(NOON).week.map(({ label }) => label).filter(Boolean)).toHaveLength(7);
  }
  speakIn("ko");
  expect([label({}), label({ every: "once" }), timingOf(draft({}), NOON).next].map(plain)).toEqual(["평일 오전 9:00", "내일 오전 9:00", "다음: 내일 오전 9:00"]);
});

it("offers the coming days, starting with today", () => {
  const { days, week } = calendar(NOON);
  expect([days[0], days[1], days[2]]).toEqual([{ day: "2026-12-30", label: "Today" }, { day: "2026-12-31", label: "Tomorrow" }, { day: "2027-01-01", label: "Fri, Jan 1" }]);
  expect(week.map(({ day }) => day)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  speakIn("de");
  expect(calendar(NOON).week[0]).toEqual({ day: 1, label: "Mo" });
});

it("says why a time cannot be used", () => {
  const why = (change: Partial<Draft>) => timingOf(draft(change), NOON);
  expect([why({ days: [] }), why({ time: "soon" }), why({ every: "once", day: "2026-12-30" })].map(({ ok, label }) => [ok, label])).toEqual([[false, "Choose at least one day."], [false, "Write a time, such as 09:00."], [false, "That time has already passed."]]);
  expect(draftOf({ every: "hour" })).toEqual({ every: "hour", day: "", days: [1, 2, 3, 4, 5], time: "09:00" });
});

/** 리드를 띄우지 않고, 맡긴 것만 적는 앱. */
function app(start: (ask: Record<string, unknown>) => Promise<unknown>) {
  const backbone = new Backbone({ start } as unknown as Leads, new Login(async () => ({})), async () => ({}));
  const here = new Here(backbone);
  const sent: SchedulesOutput[] = [];
  const opened: string[] = [];
  const feature = schedulesFeature({
    backbone, here, send: (output: SchedulesOutput) => void sent.push(output), sendNew: () => {}, list: async () => {},
    open: ({ graph }: { graph: string }) => void opened.push(graph), fail: (e: unknown) => { throw e; },
  } as unknown as App<SchedulesOutput>);
  return { backbone, sent, opened, check: () => startDue(backbone), ...feature };
}
const lead = (id: string, schedule: string, state: Lead["state"]) => ({ id, schedule, state, folders: [dir], text: "", at: 0 }) as unknown as Lead;
const book = (when = draft({})) => ({ id: null, when, project: null, folders: [dir], agent: "claude" as const, model: null, text: "sum up the news\nin three lines", files: [], apart: false, review: false, web: true, limit: 5, skills: [] });

it("starts what is due, and holds it while the last run is still going", async () => {
  const asked: Record<string, unknown>[] = [];
  const { backbone, sent, actions, check, booked } = app(async (ask) => (asked.push(ask), { id: `2026123100000${asked.length}-aaaa` }));
  actions.book(book());
  const { id } = listSchedules()[0]!;
  await vi.waitFor(() => expect(sent).toContainEqual({ booked: { ok: true, note: "", id } }));
  await check();
  expect(asked).toEqual([]);
  vi.setSystemTime(at("2026-12-31T09:00+09:00"));
  await check();
  await check();
  expect(asked).toEqual([{ agent: "claude", apart: false, review: false, web: true, limit: 5, skills: [], project: undefined, folders: [dir], text: "sum up the news\nin three lines", files: [], schedule: id }]);
  backbone.leads = [lead("20261231000001-aaaa", id, "working")];
  vi.setSystemTime(at("2027-01-01T09:00+09:00"));
  await check();
  expect([asked.length, booked().cards[0]!.waits]).toEqual([1, true]);
  backbone.leads = [lead("20261231000001-aaaa", id, "done")];
  vi.setSystemTime(at("2027-01-01T10:20+09:00"));
  await check();
  expect([asked.length, booked().cards[0]!.waits]).toEqual([2, false]);
});

it("tells the user when it could not start, and lets them run it by hand", async () => {
  let broken = true;
  const { sent, opened, actions, check, booked } = app(async () => {
    if (broken) throw new Error("the folder is gone");
    return { id: "20261231090100-aaaa", folders: [dir], text: "", at: 0 } satisfies Work;
  });
  actions.book(book(draft({ every: "once" })));
  vi.setSystemTime(at("2026-12-31T09:00+09:00"));
  const { missed } = await check();
  const [card] = booked().cards;
  expect(card).toMatchObject({ title: "sum up the news", on: false, next: "", why: "The folder is gone" });
  expect(missed).toEqual([{ key: `schedule/${card!.id}`, title: "sum up the news · Could not start", body: "The folder is gone" }]);
  broken = false;
  actions.run({ id: card!.id });
  await vi.waitFor(() => expect(opened).toEqual([placeOfWork({ id: "20261231090100-aaaa", folders: [dir], text: "", at: 0 }).graph]));
  expect(booked().cards).toHaveLength(1);
  actions.book({ ...book(draft({ every: "once" })), id: card!.id });
  expect(sent.at(-1)).toEqual({ booked: { ok: false, note: "That time has already passed.", id: "" } });
});

/** 적은 것은 src/features/schedules/wire.rs의 시험이 읽는다. */
it("sends each schedule with what the page and the editor need", async () => {
  mkdirSync(join(dir, "shop"));
  writeFileSync(join(dir, "tone.md"), "short");
  const project = saveProject({ name: "shop", folders: [join(dir, "shop")] })!;
  const { backbone, booked } = app(async () => ({}));
  backbone.projects = [project];
  const how = { agent: "claude", model: "opus", apart: true, review: false, web: false, limit: 20, skills: ["notes"] };
  saveSchedule({ project: project.id, folders: project.folders, text: "check the orders", files: [], how, when: { every: "week", days: [1, 2, 3, 4, 5], time: "09:00" } });
  vi.setSystemTime(NOON + 1000);
  const once = saveSchedule({ folders: [], text: "write the letter", files: [join(dir, "tone.md")], how: { agent: "codex", apart: false, review: false, web: true, skills: [] }, when: { every: "once", day: "2026-12-30", time: "13:00" } })!;
  takeTurn(once.id, at("2026-12-30T13:00+09:00"));
  endTurn(once.id, { at: NOON, why: "Codex is not installed" });
  const all = booked();
  expect(all.cards.map((card) => card.project)).toEqual([project.id, ""]);
  const text = all.cards.reduce((text, { id }, i) => text.replaceAll(id, `id-${i}`), JSON.stringify(all, null, 1)).replaceAll(dir, "/tmp").replaceAll(project.id, "shop");
  await expect(text + "\n").toMatchFileSnapshot("schedules.fixture.json");
});
