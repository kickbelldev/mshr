/**
 * 붙어 있는 창 하나. 백본의 목록과 지도에서 그 창에 보일 것을 셈해 보내고, 창이 시키는 것을 한다.
 * 여기에는 두 기능이 만나는 곳만 있다. 무엇을 보이고 명령을 받아 무엇을 할지는 기능마다 features/에 있다.
 * 창이 닫혀도 시킨 일은 끝까지 한다. 창이 없어도 할 일은 여기가 아니라 main.ts에서 잇는다.
 */
import { failure, type App } from "./app.js";
import type { Backbone } from "./backbone.js";
import { keyOf } from "./entities/work/place.js";
import { boardFeature, type BoardOutput } from "./features/board/index.js";
import type { News } from "./features/board/notices.js";
import { contextFeature, type ContextOutput } from "./features/context/index.js";
import { handoverFeature, type HandoverOutput } from "./features/handover/index.js";
import { mapFeature, type MapOutput } from "./features/map/index.js";
import type { Row } from "./features/map/scene.js";
import { projectsFeature, type Listed, type ProjectsOutput } from "./features/projects/index.js";
import { resultsFeature, type ResultsOutput } from "./features/results/index.js";
import { schedulesFeature, type Booked, type SchedulesOutput } from "./features/schedules/index.js";
import { servicesFeature, type ServicesOutput } from "./features/services/index.js";
import { settingsFeature } from "./features/settings/index.js";
import { forgetProject, settingsDesk, type SettingsDesk } from "./features/settings/settings.js";
import { skillsFeature, type SkillsOutput } from "./features/skills/index.js";
import type { Shelf } from "./features/skills/skills.js";
import { talkFeature, type TalkOutput } from "./features/talk/index.js";
import { taskFeature, type TaskOutput } from "./features/task/index.js";
import { Here } from "./here.js";
import { Sent } from "./lib/sent.js";
import { speakIn } from "./lib/words.js";

/** 창에 보내는 것 (src/wire.rs의 Output). */
export type Output = BoardOutput<Listed[], Shelf, SettingsDesk, Booked> | MapOutput | TaskOutput | ResultsOutput | HandoverOutput | TalkOutput<Row> | ProjectsOutput | ContextOutput | SkillsOutput | SchedulesOutput | ServicesOutput;
/** 어느 기능의 것도 아닌 명령. */
interface AppCommands {
  refresh: object;
  /** 화면의 말. 고른 것을 적는 것은 set이다. */
  language: { as: string };
}

/** project: 창을 열 때 받은 폴더. write: 창에 한 줄을 보낸다. */
export function openDesk(backbone: Backbone, { project, write }: { project?: string; write: (output: Output) => void }) {
  let closed = false;
  const sent = new Sent<Output>(write);
  for (const nothing of [{ changes: null }, { task: null }, { doing: {} }, { handed: [] }]) sent.assume(nothing);

  const reply: App["reply"] = (ok, note, key = "") => sent.send({ replied: { key, ok, closed: false, note } });
  const app: App<Output> = {
    backbone, here: new Here(backbone), leads: backbone.crew, env: backbone.login.ready, envNow: () => backbone.login.now,
    send: sent.send, sendNew: sent.sendNew, reply, fail: (error, key) => reply(false, failure(error), key),
    open(place) {
      if (keyOf(place) !== keyOf(app.here.at)) {
        results.clear();
        sent.sendNew({ handed: [] });
      }
      app.here.at = place;
      map.go(place);
    },
    list: () => board.list(),
    compare: () => results.compare(),
    paint() {
      map.draw();
      task.tell();
      results.tell();
    },
  };

  // 닫힌 창의 지도를 계속 읽지 않는다. 답이 오지 않으면 다음에 다시 읽는 것도 잡히지 않는다.
  const map = mapFeature(app, (name, args) => (closed ? new Promise(() => {}) : backbone.call(name, args)));
  const context = contextFeature({ ...app, forget: (...kinds) => sent.forget(...kinds) });
  const results = resultsFeature(app, { changed: () => (task.tell(), context.hand()), shared: () => context.read() });
  const task = taskFeature(app, { picked: map.picked, codeOf: results.codeOf });
  const handover = handoverFeature(app);
  const talk = talkFeature(app, { remarked: results.remarked, rows: map.rows });
  const projects = projectsFeature(app, { forget: forgetProject });
  const skills = skillsFeature(app);
  const settings = settingsFeature(app);
  const schedules = schedulesFeature(app);
  const services = servicesFeature({ ...app, forget: (kind) => sent.forget(kind) });
  const board = boardFeature<Listed[], Shelf, SettingsDesk, Booked>(app, project, {
    look: projects.look, projects: projects.listed, shelf: skills.shelf, settings: () => settingsDesk(app.here.projects), booked: schedules.booked,
    refresh: map.refresh, stop: map.stop, after: context.read,
  });

  const actions = {
    ...board.actions, ...map.actions, ...results.actions, ...handover.actions, ...talk.actions, ...projects.actions, ...context.actions, ...skills.actions, ...settings.actions, ...schedules.actions, ...services.actions,
    refresh: () => { map.refresh(); void app.list().then(app.compare); },
    // 이미 보낸 것도 새 말로 다시 보낸다.
    language: ({ as }: AppCommands["language"]) => {
      speakIn(as);
      sent.forget("task", "doing", "desk", "handed", "note");
      results.forget();
      services.again();
      app.paint();
      map.refresh();
      void app.list().then(app.compare);
    },
  };
  const ticking = setInterval(task.tell, 1000);

  return {
    /** 창이 한 말 하나 (src/wire.rs의 Command와 기능마다의 Command가 짝이다). 모르는 말은 듣지 않는다. */
    receive({ do: name, ...command }: { do: string }) {
      if (Object.hasOwn(actions, name)) (actions[name as keyof typeof actions] as (command: object) => void)(command);
    },
    /** 백본이 다시 읽고 있는 것을 다 읽으면, 바뀐 것을 보낸다. */
    follow: (reading: Promise<void>) => board.list(reading).then(app.compare),
    news: (news: News) => sent.send({ news }),
    /** 이 일을 보고 있으면, 백본이 거기에 한 것을 알린다. */
    told(id: string, { ok, note }: { ok: boolean; note: string }) {
      if (app.here.lead?.id === id) reply(ok, note);
    },
    close() {
      closed = true;
      clearInterval(ticking);
      services.stop();
      map.stop();
    },
  };
}
export type Desk = ReturnType<typeof openDesk>;
