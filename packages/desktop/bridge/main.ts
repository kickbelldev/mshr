/**
 * 데스크톱 앱이 함께 띄우는 프로그램. msh mcp에서 지도를 읽어 화면 한 장으로 바꿔 앱에 넘기고, 앱의 조작을 받는다.
 * 여기에는 앱과 말하는 길과, 두 기능이 만나는 곳만 있다. 무엇을 보이고 명령을 받아 무엇을 할지는 기능마다 features/에 있다.
 *
 *   MSHR_LANGUAGE=<en|ko|…> node bridge.mjs <msh.mjs> [프로젝트 폴더]
 *   표준 입력: Command 한 줄에 하나. 표준 출력: Output 한 줄에 하나.
 */
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { failure, type App } from "./app.js";
import { Leads } from "./entities/lead/leads.js";
import { keyOf } from "./entities/work/place.js";
import { boardFeature, type BoardOutput } from "./features/board/index.js";
import { contextFeature, type ContextOutput } from "./features/context/index.js";
import { handoverFeature, type HandoverOutput } from "./features/handover/index.js";
import { mapFeature, type MapOutput } from "./features/map/index.js";
import { projectsFeature, type Listed, type ProjectsOutput } from "./features/projects/index.js";
import { resultsFeature, type ResultsOutput } from "./features/results/index.js";
import { schedulesFeature, type Booked, type SchedulesOutput } from "./features/schedules/index.js";
import { settingsFeature } from "./features/settings/index.js";
import { adoptOldSettings, forgetProject, settingsDesk, settingsHere, type SettingsDesk } from "./features/settings/settings.js";
import { skillsFeature, type SkillsOutput } from "./features/skills/index.js";
import type { Shelf } from "./features/skills/skills.js";
import { talkFeature, type TalkOutput } from "./features/talk/index.js";
import { taskFeature, type TaskOutput } from "./features/task/index.js";
import { Here } from "./here.js";
import { loginEnv } from "./lib/env.js";
import { connect } from "./lib/msh.js";
import { Sent } from "./lib/sent.js";
import { speakIn } from "./lib/words.js";

type Output = BoardOutput<Listed[], Shelf, SettingsDesk, Booked> | MapOutput | TaskOutput | ResultsOutput | HandoverOutput | TalkOutput | ProjectsOutput | ContextOutput | SkillsOutput | SchedulesOutput;
/** 어느 기능의 것도 아닌 명령. */
interface AppCommands {
  refresh: object;
  /** 화면의 말. 고른 것을 적는 것은 set이다. */
  language: { as: string };
}

const [msh, given] = process.argv.slice(2);
if (!msh) throw new Error("usage: bridge.mjs <msh.mjs> [project]");
speakIn(process.env.MSHR_LANGUAGE);

const env = loginEnv();
let envNow = process.env;
void env.then((now) => {
  envNow = now;
  // 저장소가 쓰는 필터(git-lfs 등)를 core가 부르는 Git도 찾게 한다.
  if (now.PATH) process.env.PATH = now.PATH;
});

const sent = new Sent<Output>((output) => process.stdout.write(JSON.stringify(output) + "\n"));
for (const nothing of [{ changes: null }, { task: null }, { doing: {} }, { handed: [] }]) sent.assume(nothing);

const reply: App["reply"] = (ok, note, key = "") => sent.send({ replied: { key, ok, closed: false, note } });
const app: App<Output> = {
  here: new Here(() => envNow), leads: new Leads(resolve(msh), env), env, envNow: () => envNow,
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

const call = connect(msh);
const map = mapFeature(app, call);
const context = contextFeature({ ...app, forget: (...kinds) => sent.forget(...kinds) });
const results = resultsFeature(app, { changed: () => (task.tell(), context.hand()), shared: () => context.read() });
const task = taskFeature(app, { picked: map.picked, codeOf: results.codeOf });
const handover = handoverFeature(app, { confirms: (project) => settingsHere(project).confirm });
const talk = talkFeature(app, { remarked: results.remarked });
const projects = projectsFeature(app, { forget: forgetProject });
const skills = skillsFeature(app);
const settings = settingsFeature(app);
const schedules = schedulesFeature(app);
const board = boardFeature<Listed[], Shelf, SettingsDesk, Booked>(app, call, given, {
  projects: projects.listed, shelf: skills.shelf, settings: () => settingsDesk(app.here.projects), booked: schedules.booked,
  finished: handover.finished, refresh: map.refresh, stop: map.stop, after: context.read,
});

const actions = {
  ...board.actions, ...map.actions, ...results.actions, ...handover.actions, ...talk.actions, ...projects.actions, ...context.actions, ...skills.actions, ...settings.actions, ...schedules.actions,
  refresh: () => { map.refresh(); void app.list().then(app.compare); },
  // 이미 보낸 것도 새 말로 다시 보낸다.
  language: ({ as }: AppCommands["language"]) => {
    speakIn(as);
    sent.forget("task", "doing", "desk", "handed", "note");
    results.forget();
    app.paint();
    map.refresh();
    void app.list().then(app.compare);
  },
};
/** 앱이 하는 말 (src/wire.rs의 Command와 기능마다의 Command가 짝이다). */
type Command = { [K in keyof typeof actions]: { do: K } & Parameters<(typeof actions)[K]>[0] }[keyof typeof actions];

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    const { do: name, ...rest } = JSON.parse(line) as Command;
    (actions[name] as (command: object) => void)(rest);
  })
  // 앱이 닫히면 함께 끝난다. msh mcp도 표준 입력이 닫혀 끝난다.
  .on("close", () => process.exit(0));

const complain = (what: string) => (e: unknown) => process.stderr.write(`mshr: ${what}: ${(e as Error).message}\n`);
async function watch() {
  await app.list().then(app.compare).catch(complain("could not read the work list"));
  // 지난번 일이 끝났는지 알아야 하므로 목록을 읽은 뒤에 본다.
  await schedules.check().catch(complain("could not start scheduled work"));
  setTimeout(watch, 3000);
}
try {
  adoptOldSettings();
} catch (e) {
  complain("could not carry over the settings")(e);
}
void watch();
/** 다 넣고 오래된 worktree를 치운다. 앱을 며칠씩 켜 둘 수 있다. */
const tidy = () => void app.leads.copies.tidy().catch(complain("could not clear old copies"));
tidy();
setInterval(tidy, 6 * 3_600_000);
setInterval(task.tell, 1000);
