import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { physical, replaceFile, withDirLock } from "@mshr/core";
import { addFiles } from "./context.js";
import { stateHome } from "./state-home.js";

/**
 * 때가 되면 새 작업으로 맡길 요청. <상태 폴더>/schedules/<id>/schedule.json 하나가 예약 하나이고, 붙인 파일은 그 옆 files/에 있다.
 * 언제가 그때인지와, 한 번의 때를 한 곳만 가져가게 하는 일은 여기서만 정한다. 때를 지켜보다가 일을 맡기는 것은 앱이 한다.
 *
 * 다음 때를 적어 두지 않고 from(이 시각까지의 때는 지나갔다)에서 셈한다. 그래서 컴퓨터의 시간대가 바뀌어도 고른 시각 그대로 돈다.
 * 앱이 꺼져 있거나 컴퓨터가 자는 동안 여러 번 지나쳤어도 때는 하나다: 다시 켰을 때 한 번만 맡긴다.
 */
export interface Schedule {
  id: string;
  /** 속한 프로젝트의 id. 없으면 어디에도 속하지 않는다. */
  project?: string;
  /** 맡길 폴더. 비었으면 폴더 없이 맡긴다. */
  folders: string[];
  text: string;
  /** 함께 줄 파일. 예약의 폴더에 베껴 둔 것이다. */
  files: string[];
  /** 누가 어떻게 하는가. 여기서는 읽지 않고 그대로 돌려준다. */
  how: Record<string, unknown>;
  when: When;
  /** 꺼 두면 때가 와도 맡기지 않는다. */
  on: boolean;
  from: number;
  /** 만든 시각 */
  at: number;
  /** 마지막으로 맡긴 때. why: 맡기지 못한 까닭. */
  last?: { at: number; work?: string; why?: string };
}

/** 날짜와 시각은 이 컴퓨터의 시간대로 읽는다. day: YYYY-MM-DD, time: HH:MM, days: 요일(일요일이 0). */
export type When = { every: "once"; day: string; time: string } | { every: "hour" } | { every: "week"; days: number[]; time: string };

const ID = /^[0-9a-f]{8}$/;
const home = () => join(stateHome(), "schedules");
const dirOf = (id: string) => join(home(), id);

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 이 모양으로 적을 수 있는 것인가. */
export function isWhen(when: unknown): when is When {
  const { every, day, time, days } = Object(when) as Record<string, unknown>;
  if (every === "hour") return true;
  if (typeof time !== "string" || !TIME.test(time)) return false;
  if (every === "once") return typeof day === "string" && DAY.test(day) && !Number.isNaN(Date.parse(day));
  return every === "week" && Array.isArray(days) && days.length > 0 && days.every((one) => Number.isInteger(one) && one >= 0 && one <= 6);
}

/** from보다 뒤의 첫 때. 한 번뿐인 때가 지나갔으면 undefined. */
export function nextTime(when: When, from: number): number | undefined {
  const start = new Date(from);
  const [year, month, date] = [start.getFullYear(), start.getMonth(), start.getDate()];
  if (when.every === "hour") {
    // 30분이나 45분 어긋난 시간대에서도 시계의 정각이다.
    const hour = new Date(from);
    hour.setMinutes(0, 0, 0);
    return hour.getTime() + 3_600_000;
  }
  const [hours, minutes] = when.time.split(":").map(Number) as [number, number];
  if (when.every === "once") {
    const [y, m, d] = when.day.split("-").map(Number) as [number, number, number];
    const only = new Date(y, m - 1, d, hours, minutes).getTime();
    return only > from ? only : undefined;
  }
  // 고른 요일이 오늘 하나이고 시각이 지났으면 이레 뒤다.
  for (let i = 0; i <= 7; i++) {
    const day = new Date(year, month, date + i, hours, minutes);
    if (day.getTime() > from && when.days.includes(day.getDay())) return day.getTime();
  }
  return undefined;
}

/** 다음에 맡길 때. 이미 지났으면 지금 맡길 차례다. 꺼 두었으면 없다. */
export const dueAt = ({ on, when, from }: Pick<Schedule, "on" | "when" | "from">): number | undefined => (on ? nextTime(when, from) : undefined);

export function readSchedule(id: string): Schedule | undefined {
  if (!ID.test(id)) return undefined;
  try {
    const { project, folders, text, files, how, when, on, from, at, last } = JSON.parse(readFileSync(join(dirOf(id), "schedule.json"), "utf8")) as Partial<Schedule>;
    const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");
    if (typeof text !== "string" || typeof at !== "number" || typeof from !== "number" || !strings(folders) || !isWhen(when)) return undefined;
    return {
      id, folders, text, files: strings(files) ? files : [], how: Object(how) as Record<string, unknown>, when, on: on === true, from, at,
      ...(typeof project === "string" ? { project } : {}),
      ...(typeof last?.at === "number" ? { last } : {}),
    };
  } catch {
    return undefined;
  }
}

/** 만든 순서대로. */
export function listSchedules(): Schedule[] {
  let ids: string[];
  try {
    ids = readdirSync(home());
  } catch {
    return [];
  }
  return ids.flatMap((id) => readSchedule(id) ?? []).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

function write(schedule: Schedule): Schedule {
  mkdirSync(dirOf(schedule.id), { recursive: true, mode: 0o700 });
  replaceFile(join(dirOf(schedule.id), "schedule.json"), JSON.stringify(schedule, null, 1) + "\n");
  return schedule;
}

/** 읽고 고치는 사이에 다른 창이 같은 예약을 고치거나 맡기지 못하게 한다. */
function change<T>(id: string, how: (schedule: Schedule) => T): T | undefined {
  if (!readSchedule(id)) return undefined;
  return withDirLock(`${dirOf(id)}.lock`, () => {
    const schedule = readSchedule(id);
    return schedule && how(schedule);
  });
}

/** 붙인 파일을 예약의 폴더에 베낀다. 원래 것이 바뀌거나 사라져도 때가 되면 줄 수 있다. 이미 베껴 둔 것은 그대로 쓰고, 뺀 것은 지운다. */
function keepFiles(id: string, given: string[]): string[] {
  const dir = join(dirOf(id), "files");
  const files = given.map((file) => (dirname(file) === dir ? file : join(dir, addFiles(dir, [file])[0]!)));
  const names = new Set(files.map((file) => basename(file)));
  for (const name of files.length || given.length ? readdirSync(dir) : []) if (!names.has(name)) rmSync(join(dir, name), { recursive: true, force: true });
  if (!files.length) rmSync(dir, { recursive: true, force: true });
  return files;
}

/** id가 없으면 새로 만든다. 그새 지워진 예약을 고치면 undefined. 고친 예약은 다시 켜지고, 지난번에 맡기지 못한 까닭은 지워진다. */
export function saveSchedule({ id, when, folders, files, ...given }: Pick<Schedule, "project" | "folders" | "text" | "files" | "how" | "when"> & { id?: string }, now = Date.now()): Schedule | undefined {
  const save = (old?: Schedule) => {
    const made = old ?? { id: randomUUID().slice(0, 8), at: now };
    // 때를 그대로 두고 다른 것만 고쳤으면, 이미 온 차례를 건너뛰지 않는다.
    const from = old?.on && JSON.stringify(old.when) === JSON.stringify(when) ? old.from : now;
    const { project, text, how } = given;
    return write({ id: made.id, ...(project ? { project } : {}), folders: folders.map(physical), text, files: keepFiles(made.id, files), how, when, on: true, from, at: made.at, ...(old?.last && !old.last.why ? { last: old.last } : {}) });
  };
  return id === undefined ? save() : change(id, save);
}

/** 다시 켜면 그때부터의 때만 센다. 꺼 둔 동안 지나친 것을 한꺼번에 맡기지 않는다. */
export const switchSchedule = (id: string, on: boolean, now = Date.now()): Schedule | undefined => change(id, (schedule) => write({ ...schedule, on, ...(on ? { from: now, last: schedule.last?.why ? undefined : schedule.last } : {}) }));

export const removeSchedule = (id: string): void => void change(id, () => rmSync(dirOf(id), { recursive: true, force: true }));

/**
 * 때가 됐으면 이번 차례를 가져간다. 앱이 둘 떠 있어도 한 곳만 받는다. 때가 아니거나 이미 가져갔으면 undefined.
 * 맡기기 전에 적으므로, 맡기다가 앱이 꺼지면 이번 차례는 건너뛴다. 같은 일을 두 번 하는 것보다 낫다.
 */
export function takeTurn(id: string, now = Date.now()): Schedule | undefined {
  return change(id, (schedule) => {
    const due = dueAt(schedule);
    if (due === undefined || due > now) return undefined;
    return write({ ...schedule, on: schedule.when.every !== "once", from: now, last: { at: now } });
  });
}

/** 이번 차례가 어떻게 됐는지 적는다. 한 번뿐인 예약은 맡겼으면 할 일을 다 해 지운다. 맡기지 못했으면 사용자가 보고 고칠 수 있게 남긴다. */
export function endTurn(id: string, last: NonNullable<Schedule["last"]>): void {
  change(id, (schedule) => {
    if (last.work && schedule.when.every === "once" && !schedule.on) rmSync(dirOf(id), { recursive: true, force: true });
    else write({ ...schedule, last });
  });
}
