/** 예약: 때가 되면 요청을 새 작업으로 맡긴다. 때를 셈하고 적는 것은 @mshr/project의 schedules.ts이고, 여기서는 지켜보다가 맡기고 화면에 보인다. */
import { dueAt, endTurn, listSchedules, placeOfWork, projectFinder, readSchedule, removeSchedule, saveSchedule, switchSchedule, takeTurn, type Schedule } from "@mshr/project";
import { basename } from "node:path";
import { failure, type Actions, type App } from "../../app.js";
import type { AgentName } from "../../entities/agent/agents.js";
import { isBusy } from "../../entities/work/state.js";
import { titleOf } from "../../entities/work/title.js";
import { labeled, type Labeled } from "../../here.js";
import { say } from "../../lib/words.js";
import { calendar, draftOf, labelOf, nextLabel, timingOf, whenIn, type Calendar, type Draft, type Timing } from "./times.js";

/** 맡길 때 함께 정하는 것 (Schedule의 how). */
interface How { agent: AgentName; model?: string; apart: boolean; review: boolean; web: boolean; skills: string[] }

/** 예약 하나를 보이는 데 쓰는 것. */
export interface Card extends How {
  id: string;
  /** 속한 프로젝트의 id. 없으면 "" */
  project: string;
  title: string; text: string;
  files: { path: string; name: string }[];
  folders: Labeled[];
  /** 언제마다인지와, 고칠 때 다시 고를 것 */
  when: string; draft: Draft;
  /** 다음 때. 꺼 두었거나 지나갔으면 비어 있다. short: 목록에 쓸 짧은 것. */
  next: string; short: string;
  on: boolean;
  /** 때가 됐는데 지난번 일이 아직 끝나지 않았다. */
  waits: boolean;
  /** 지난번에 맡기지 못한 까닭 */
  why?: string;
}
export interface Booked { cards: Card[]; calendar: Calendar }

export type SchedulesOutput =
  | { timing: Timing }
  | { booked: { ok: boolean; note: string; id: string } }
  /** 맡기지 못한 예약을 알린다. 누르면 그 예약이 열린다. */
  | { news: { show: { key: string; title: string; body: string }[]; gone: string[] } };
export interface SchedulesCommands {
  /** 고르는 중인 때를 글로 읽어 달라고 한다. */
  timing: { when: Draft };
  /** 예약하거나(id가 null) 고친다. */
  book: { id: string | null; when: Draft; project: string | null; folders: string[]; model: string | null; text: string; files: string[] } & Omit<How, "model">;
  pause: { id: string; on: boolean };
  /** 때를 기다리지 않고 지금 한 번 맡긴다. 예약은 그대로 있다. */
  run: { id: string };
  unbook: { id: string };
}

/** 알림의 이름 앞에 붙여 작업의 열쇠와 가린다 (src/features/schedules/mod.rs의 NOTICE). */
const NOTICE = "schedule/";

export function schedulesFeature({ here, leads, send, fail, open, list }: App<SchedulesOutput>) {
  /** 지난번에 맡긴 일이 아직 돌고 있다. 사용자의 답을 기다리는 일은 다음 차례를 막지 않는다. */
  const running = (id: string) => here.leads.some((lead) => lead.schedule === id && isBusy(lead, here.runOf(lead)));

  function start({ id, project, folders, text, files, how }: Schedule) {
    return leads.start({ ...(how as unknown as How), project, folders, text, files, schedule: id });
  }

  function cardOf(schedule: Schedule, now: number, homeFor: ReturnType<typeof projectFinder>): Card {
    const { id, project, folders, text, files, how, when, on, last } = schedule;
    const due = dueAt(schedule);
    const home = here.projects.find((one) => one.id === project) ?? (folders.length ? homeFor(folders[0]!) : undefined);
    return {
      apart: false, review: false, web: false, skills: [], ...(how as Partial<How>), agent: how.agent as AgentName,
      id, project: home?.id ?? "", title: titleOf(text), text, files: files.map((path) => ({ path, name: basename(path) })), folders: labeled(folders),
      when: labelOf(when, now), draft: draftOf(when),
      ...(due === undefined ? { next: "", short: "" } : nextLabel(Math.max(due, now), now)),
      on, waits: due !== undefined && due <= now && running(id), ...(last?.why ? { why: last.why } : {}),
    };
  }

  /** 때가 된 예약을 맡긴다. 지난번 일이 아직 돌고 있으면 끝날 때까지 미룬다. */
  async function check(): Promise<void> {
    let began = false;
    for (const { id } of listSchedules().filter((one) => (dueAt(one) ?? Infinity) <= Date.now() && !running(one.id))) {
      const turn = takeTurn(id);
      if (!turn) continue;
      began = true;
      const at = Date.now();
      try {
        endTurn(id, { at, work: (await start(turn)).id });
      } catch (e) {
        const why = failure(e);
        endTurn(id, { at, why });
        send({ news: { show: [{ key: NOTICE + id, title: `${titleOf(turn.text)} · ${say("Could not start")}`, body: why }], gone: [] } });
      }
    }
    if (began) await list();
  }

  const booked = (): Booked => {
    const [now, homeFor] = [Date.now(), projectFinder(here.projects)];
    return { cards: listSchedules().map((schedule) => cardOf(schedule, now, homeFor)), calendar: calendar(now) };
  };

  const actions: Actions<SchedulesCommands> = {
    timing: ({ when }) => send({ timing: timingOf(when, Date.now()) }),
    book: ({ id, when, project, folders, text, files, model, ...how }) => {
      try {
        const saved = saveSchedule({ ...(id === null ? {} : { id }), when: whenIn(when, Date.now()), ...(project === null ? {} : { project }), folders, text, files, how: { ...how, ...(model === null ? {} : { model }) } });
        if (!saved) throw new Error(say("This schedule is no longer there."));
        // 만든 예약이 목록에 있어야 앱이 그 화면을 열 수 있다.
        void list().then(() => send({ booked: { ok: true, note: "", id: saved.id } }));
      } catch (e) {
        send({ booked: { ok: false, note: failure(e), id: "" } });
      }
    },
    pause: ({ id, on }) => { switchSchedule(id, !on); void list(); },
    run: ({ id }) => {
      const schedule = readSchedule(id);
      if (schedule) void start(schedule).then((lead) => { open(placeOfWork(lead)); return list(); }, fail);
    },
    unbook: ({ id }) => { removeSchedule(id); void list(); },
  };
  return { actions, booked, check };
}
