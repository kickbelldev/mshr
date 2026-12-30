/** 예약의 때를 글로 읽고 쓴다. 어느 때가 다음인지는 @mshr/project의 schedules.ts가 셈한다. */
import { isWhen, nextTime, type When } from "@mshr/project";
import { locale, say } from "../../lib/words.js";

/** 앱에서 고르는 중인 때. 고르지 않은 칸도 함께 온다. time은 사용자가 쓴 그대로다. */
export interface Draft { every: When["every"]; day: string; days: number[]; time: string }
/** 고를 수 있는 날과, 그 말의 차례로 놓은 요일. */
export interface Calendar { days: { day: string; label: string }[]; week: { day: number; label: string }[] }
/** 고른 때를 읽은 것. ok가 아니면 label은 까닭이다. */
export interface Timing { ok: boolean; label: string; next: string }

/** 앞으로 고를 수 있는 날의 수 */
const AHEAD = 90;
const DAY = 86_400_000;
const language = () => locale ?? "en";
const dateOf = (at: Date) => [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
/** 정오로 세어, 하루가 23시간이나 25시간인 날에도 날짜가 어긋나지 않는다. */
const noon = (at: number, ahead = 0) => { const day = new Date(at); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + ahead, 12); };
const weekday = (day: number) => new Date(2026, 0, 4 + day, 12).toLocaleDateString(language(), { weekday: "short" });
const clockOf = (at: number) => new Date(at).toLocaleTimeString(language(), { timeStyle: "short" });

/** 오늘, 내일, 아니면 요일과 날짜. */
function dayOf(at: number, now: number): string {
  const ahead = Math.round((noon(at).getTime() - noon(now).getTime()) / DAY);
  if (ahead !== 0 && ahead !== 1) return new Date(at).toLocaleDateString(language(), { weekday: "short", month: "short", day: "numeric" });
  return new Intl.RelativeTimeFormat(language(), { numeric: "auto" }).format(ahead, "day").replace(/^./u, (first) => first.toLocaleUpperCase(language()));
}
const momentOf = (at: number, now: number) => say("{day} at {time}", { day: dayOf(at, now), time: clockOf(at) });

/** 일주일의 첫 요일. 모르면 월요일이다. */
function firstDay(): number {
  const here = new Intl.Locale(language()) as Intl.Locale & { getWeekInfo?: () => { firstDay: number } };
  return (here.getWeekInfo?.().firstDay ?? 1) % 7;
}
const weekFrom = (first = firstDay()) => Array.from({ length: 7 }, (_, i) => (first + i) % 7);

export const calendar = (now: number): Calendar => ({
  days: Array.from({ length: AHEAD }, (_, ahead) => noon(now, ahead)).map((at) => ({ day: dateOf(at), label: dayOf(at.getTime(), now) })),
  week: weekFrom().map((day) => ({ day, label: weekday(day) })),
});

/** 사람이 쓴 시각을 HH:MM으로. 9, 9:30, 930, 9pm, 21.30을 알아듣는다. */
export function timeIn(text: string): string | undefined {
  const [, hour, minute = "0", half] = /^\s*(\d{1,2})(?:\s*[:.]?\s*(\d{2}))?\s*([ap])?\.?(?:m\.?)?\s*$/i.exec(text.normalize("NFKC")) ?? [];
  if (hour === undefined || (half && (+hour < 1 || +hour > 12))) return undefined;
  const hours = half ? (+hour % 12) + (half.toLowerCase() === "p" ? 12 : 0) : +hour;
  return hours < 24 && +minute < 60 ? `${String(hours).padStart(2, "0")}:${String(+minute).padStart(2, "0")}` : undefined;
}

/** 고른 것을 때로. 아직 때가 아니면 까닭을 던진다. */
export function whenIn({ every, day, days, time: written }: Draft, now: number): When {
  if (every === "hour") return { every };
  if (every === "week" && !days.length) throw new Error(say("Choose at least one day."));
  const time = timeIn(written);
  if (!time) throw new Error(say("Write a time, such as 09:00."));
  const when: When = every === "once" ? { every, day, time } : { every, days: [...new Set(days)].sort(), time };
  if (!isWhen(when)) throw new Error(say("Choose when to run it."));
  if (nextTime(when, now) === undefined) throw new Error(say("That time has already passed."));
  return when;
}

/** 저장한 때를 다시 고를 수 있게. 고르지 않은 칸은 처음 고를 때의 값이다. */
export const draftOf = (when: When): Draft => ({ day: "", days: [1, 2, 3, 4, 5], time: "09:00", ...when });

export function labelOf(when: When, now: number): string {
  if (when.every === "hour") return say("Every hour");
  const [hours, minutes] = when.time.split(":").map(Number) as [number, number];
  if (when.every === "once") {
    const [year, month, date] = when.day.split("-").map(Number) as [number, number, number];
    return momentOf(new Date(year, month - 1, date, hours, minutes).getTime(), now);
  }
  const time = clockOf(new Date(2026, 0, 1, hours, minutes).getTime());
  const chosen = [...when.days].sort().join("");
  if (chosen === "0123456") return say("Every day at {time}", { time });
  if (chosen === "12345") return say("Weekdays at {time}", { time });
  if (chosen === "06") return say("Weekends at {time}", { time });
  return say("{day} at {time}", { day: weekFrom().filter((day) => when.days.includes(day)).map(weekday).join(", "), time });
}

/** 다음 때. short: 목록의 좁은 자리에 쓸 것. 오늘이면 시각만, 아니면 날만. */
export const nextLabel = (at: number, now: number) => ({ next: momentOf(at, now), short: noon(at).getTime() === noon(now).getTime() ? clockOf(at) : dayOf(at, now) });

export function timingOf(draft: Draft, now: number): Timing {
  try {
    const when = whenIn(draft, now);
    return { ok: true, label: labelOf(when, now), next: say("Next: {time}", { time: nextLabel(nextTime(when, now)!, now).next }) };
  } catch (e) {
    return { ok: false, label: (e as Error).message, next: "" };
  }
}
