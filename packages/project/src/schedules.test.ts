import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dueAt, endTurn, isWhen, listSchedules, nextTime, readSchedule, removeSchedule, saveSchedule, switchSchedule, takeTurn, type When } from "./schedules.js";

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "mshr-schedules-")));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
  vi.stubEnv("TZ", "Asia/Seoul");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const at = (text: string) => new Date(text).getTime();
const said = (time: number | undefined) => time && new Date(time).toLocaleString("sv").slice(0, 16);
/** 2026-12-30은 수요일이다. */
const NOON = "2026-12-30T12:00";
const weekdays: When = { every: "week", days: [1, 2, 3, 4, 5], time: "09:00" };
const book = (when: When, now = at(NOON)) => saveSchedule({ folders: [dir], text: "sum up the news", files: [], how: { agent: "claude" }, when }, now)!;

it("finds the next time from the clock of this computer", () => {
  const next = (when: When, from = NOON) => said(nextTime(when, at(from)));
  expect(next(weekdays)).toBe("2026-12-31 09:00");
  expect(next(weekdays, "2027-01-01T09:00")).toBe("2027-01-04 09:00");
  // 오늘 하나만 골랐고 시각이 지났거나 꼭 그때면 다음 주다.
  expect(next({ every: "week", days: [3], time: "12:00" })).toBe("2027-01-06 12:00");
  expect(next({ every: "week", days: [3], time: "12:01" })).toBe("2026-12-30 12:01");
  expect(next({ every: "hour" }, "2026-12-30T23:10")).toBe("2026-12-31 00:00");
  expect(next({ every: "hour" })).toBe("2026-12-30 13:00");
  expect(next({ every: "once", day: "2027-01-02", time: "07:30" })).toBe("2027-01-02 07:30");
  expect(next({ every: "once", day: "2026-12-30", time: "11:59" })).toBeUndefined();
});

it("keeps the time the user chose across a change of clocks and of time zone", () => {
  vi.stubEnv("TZ", "America/New_York");
  const daily: When = { every: "week", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" };
  // 2027-03-14에 시계를 한 시간 당긴다.
  expect([nextTime(daily, at("2027-03-13T09:00")), nextTime(daily, at("2027-03-14T09:00"))].map(said)).toEqual(["2027-03-14 09:00", "2027-03-15 09:00"]);
  const { id } = book(daily, at("2027-01-05T10:00"));
  vi.stubEnv("TZ", "Asia/Seoul");
  expect(said(dueAt(readSchedule(id)!))).toBe("2027-01-06 09:00");
});

it("turns away what is not a time", () => {
  for (const when of [null, {}, { every: "day" }, { every: "week", days: [], time: "09:00" }, { every: "week", days: [7], time: "09:00" }, { every: "week", days: [1], time: "9:00" }, { every: "once", day: "2026-13-01", time: "09:00" }, { every: "once", day: "2026-12-31", time: "24:00" }]) expect(isWhen(when)).toBe(false);
  for (const when of [weekdays, { every: "hour" }, { every: "once", day: "2026-12-31", time: "00:00" }]) expect(isWhen(when)).toBe(true);
});

it("gives a turn once, however many were missed", () => {
  const { id } = book(weekdays);
  expect(takeTurn(id, at("2026-12-31T08:59"))).toBeUndefined();
  // 새해 첫 주 내내 꺼져 있었다.
  const late = at("2027-01-08T15:00");
  expect(takeTurn(id, late)).toMatchObject({ id, text: "sum up the news", on: true });
  expect(takeTurn(id, late)).toBeUndefined();
  endTurn(id, { at: late, work: "20270108150000-ab12" });
  expect(readSchedule(id)).toMatchObject({ last: { at: late, work: "20270108150000-ab12" } });
  expect(said(dueAt(readSchedule(id)!))).toBe("2027-01-11 09:00");
});

it("drops a one-time schedule once its work started, and keeps it when it could not", () => {
  const once: When = { every: "once", day: "2026-12-30", time: "13:00" };
  const [good, bad] = [book(once), book(once)];
  const now = at("2026-12-30T13:00");
  for (const { id } of [good, bad]) expect(takeTurn(id, now)).toBeDefined();
  endTurn(good.id, { at: now, work: "20261230130000-ab12" });
  endTurn(bad.id, { at: now, why: "the folder is gone" });
  expect(listSchedules().map(({ id, on, last }) => [id, on, last?.why])).toEqual([[bad.id, false, "the folder is gone"]]);
  expect(saveSchedule({ ...bad, when: { ...once, time: "14:00" } }, now)).toMatchObject({ on: true });
  expect(readSchedule(bad.id)!.last).toBeUndefined();
});

it("counts from the moment it is switched on again", () => {
  const { id } = book(weekdays);
  switchSchedule(id, false);
  expect(dueAt(readSchedule(id)!)).toBeUndefined();
  expect(takeTurn(id, at("2027-01-04T10:00"))).toBeUndefined();
  switchSchedule(id, true, at("2027-01-04T10:00"));
  expect(said(dueAt(readSchedule(id)!))).toBe("2027-01-05 09:00");
});

it("keeps a turn that already came when only the request changes", () => {
  const old = book(weekdays);
  const late = at("2026-12-31T09:30");
  const edit = (when: When) => saveSchedule({ ...old, text: "sum up the week", when }, late)!;
  expect(said(dueAt(edit(weekdays)))).toBe("2026-12-31 09:00");
  expect(said(dueAt(edit({ ...weekdays, time: "08:00" })))).toBe("2027-01-01 08:00");
  expect(listSchedules()).toHaveLength(1);
  removeSchedule(old.id);
  expect([edit(weekdays), listSchedules(), existsSync(join(dir, "state/schedules", old.id))]).toEqual([undefined, [], false]);
});

it("keeps its own copy of the attached files", () => {
  const [a, b] = ["a.txt", "b.txt"].map((name) => (writeFileSync(join(dir, name), name), join(dir, name))) as [string, string];
  const made = saveSchedule({ folders: [], text: "read", files: [a, b], how: {}, when: weekdays })!;
  rmSync(a);
  expect(made.files.map((file) => readFileSync(file, "utf8"))).toEqual(["a.txt", "b.txt"]);
  const fewer = saveSchedule({ ...made, files: [made.files[1]!] })!;
  expect([fewer.files, existsSync(made.files[0]!), existsSync(b)]).toEqual([[made.files[1]], false, true]);
  expect(saveSchedule({ ...fewer, files: [] })!.files).toEqual([]);
  expect(existsSync(join(made.files[1]!, ".."))).toBe(false);
});
