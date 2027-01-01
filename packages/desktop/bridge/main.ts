/**
 * 앱의 백본. 창과 따로 돌면서 에이전트를 부리고, 때가 된 예약을 맡기고, 끝난 일을 거둔다. 창은 여기에 붙어 화면을 받아 그리고 사용자의 조작을 보낸다.
 * 창이 처음 붙으려 할 때 창이 띄운다(src/bridge.rs). 창을 닫아도 할 일이 남아 있으면 계속 돌고, 없으면 끝난다.
 * 기다리는 예약이 있으면 컴퓨터를 다시 켠 뒤에도 로그인할 때 뜬다(lib/at-login.ts).
 *
 *   node bridge.mjs <msh.mjs> <판> [앱의 실행 파일] [언어]
 *   창과는 <상태 폴더>/desktop/backbone.sock으로 말한다. 규격은 README의 "창과 백본의 규격"에 있다.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { stateHome } from "@mshr/project";
import { Backbone } from "./backbone.js";
import { openDesk, type Desk } from "./desk.js";
import { Leads } from "./entities/lead/leads.js";
import { callsIn, Notices, type News } from "./features/board/notices.js";
import { applyFinished } from "./features/handover/auto-apply.js";
import { isDue, isWaiting, startDue } from "./features/schedules/due.js";
import { adoptOldSettings, settingsHere } from "./features/settings/settings.js";
import { atLogin } from "./lib/at-login.js";
import { forgetOpener, Login } from "./lib/env.js";
import { claim, openGate, type Line, type Listener } from "./lib/gate.js";
import { connect } from "./lib/msh.js";
import { notifier } from "./lib/notifier.js";
import { speakIn } from "./lib/words.js";

/** 창이 처음 하는 말. build: 창이 함께 실린 백본의 판. */
interface Hello { hello: { build: string; language: string; project: string | null } }

/** 목록을 다시 읽는 사이. 창이 없으면 드물게 읽는다. WAITING: 예약만 기다릴 때, 때가 됐는지 보는 사이. */
const WATCHED = 3000;
const WORKING = 5000;
const WAITING = 15_000;
/** 물러날 때 하던 일을 기다려 주는 동안 */
const PATIENCE = 20_000;

const [msh, build = "", app, language] = process.argv.slice(2);
if (!msh) throw new Error("usage: bridge.mjs <msh.mjs> <build> [app] [language]");
const dir = join(stateHome(), "desktop");
const release = claim(dir);
// 먼저 도는 백본이 있다. 창은 거기에 붙는다.
if (!release) process.exit(0);

const complain = (what: string) => (e: unknown) => void process.stderr.write(`${new Date().toISOString()} mshr: ${what}: ${(e as Error)?.stack ?? e}\n`);
// 상태는 모두 디스크에 있고 매번 다시 읽는다. 하나가 잘못됐다고 멈추면 예약과 끝난 일을 돌볼 것이 없어진다.
process.on("uncaughtException", complain("something went wrong"));
process.on("unhandledRejection", complain("something went wrong"));

// 로그인 셸을 거치지 않고 띄우는 것(msh mcp, core가 부르는 Git)도 이 프로그램의 환경을 물려받는다.
forgetOpener(process.env);
// 창이 붙으면 창의 말을 따른다. 그 전에 맡기지 못한 예약의 까닭도 사용자의 말로 적는다.
speakIn(language);
const login = new Login();
const server = connect(msh);
const backbone = new Backbone(new Leads(resolve(msh), login.ready), login, server.call);
const desks = new Set<Desk>();
const lines = new Set<Line>();

backbone.finished = async (id) => {
  const told = await applyFinished(backbone, id, (project) => settingsHere(project).confirm);
  if (told) for (const desk of desks) desk.told(id, told);
};

const notify = notifier(app, complain("could not show a notification"));
/** 사용자를 부른다. 창이 있으면 창이 보고 있는 일인지 가려 알리고, 하나도 없으면 여기서 알린다. */
function call(news: News): void {
  if (!news.show.length && !news.gone.length) return;
  if (!desks.size) return notify(news);
  for (const desk of desks) desk.news(news);
}
const notices = new Notices();
backbone.renewed = () => call(notices.read(callsIn(backbone)));

const wakeAtLogin = atLogin(app, stateHome());
/** 기다릴 예약이 있는가. 있는 동안에는 로그인할 때도 뜨게 해 둔다. 앱을 지웠으면 에이전트에게 줄 msh가 없어 기다릴 것도 없다. */
function expects(): boolean {
  const expected = isWaiting() && existsSync(msh!);
  try {
    wakeAtLogin(expected);
  } catch (e) {
    complain("could not set the app to start at login")(e);
  }
  return expected;
}

/** 창이 있든 없든 할 일을 한 바퀴 돈다. */
async function tend(): Promise<void> {
  const read = backbone.read();
  await read.catch(() => {});
  // 지난번 일이 끝났는지 알아야 하므로 목록을 읽은 뒤에 본다.
  const { began, missed } = await startDue(backbone);
  expects();
  call({ show: missed, gone: [] });
  await (began ? backbone.read() : read);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let going = false;
let leaving = false;
/** 창도 도는 에이전트도 없어 예약만 기다린다. */
let resting = false;
function next(wait: number): void {
  clearTimeout(timer);
  if (!leaving) timer = setTimeout(round, wait);
}
async function round(): Promise<void> {
  if (resting && !isDue()) return rest();
  going = true;
  resting = false;
  // 읽기 전에 이미 한가했어야, 읽은 것에 창이 마지막으로 시킨 일까지 들어 있다.
  const idle = !desks.size && !backbone.crew.busy && !backbone.services.busy;
  const tending = tend();
  await Promise.all([tending.catch(complain("could not read the work list")), ...[...desks].map((desk) => desk.follow(tending).catch(() => {}))]);
  going = false;
  resting = idle && !desks.size && !backbone.isWorking && !backbone.services.busy;
  if (resting) return rest();
  next(desks.size ? WATCHED : WORKING);
}
/** 다음 예약까지는 읽어서 할 일이 없다. 기다릴 예약이 없으면 끝난다. */
function rest(): void {
  server.rest();
  if (expects()) next(WAITING);
  else void leave();
}

/** 새로 붙는 창을 받지 않고, 하던 일을 마치고 끝난다. */
async function leave(): Promise<void> {
  if (leaving) return;
  leaving = true;
  clearTimeout(timer);
  closeGate?.();
  backbone.services.stop();
  for (const line of lines) line.end();
  const until = Date.now() + PATIENCE;
  // 창에 보낸 마지막 말이 나갈 틈도 준다.
  do await new Promise((done) => setTimeout(done, 100)); while (backbone.crew.busy && Date.now() < until);
  release!();
  process.exit(0);
}

function meet(line: Line): Listener {
  let desk: Desk | undefined;
  lines.add(line);
  return {
    heard(message) {
      if (desk) return desk.receive(message as { do: string });
      const { hello } = message as Partial<Hello>;
      if (!hello || leaving) return line.end();
      if (hello.build !== build) {
        // 앱이 새 판으로 바뀌었다. 자리를 내주면 창이 자기 판의 백본을 띄운다. 먼저 붙어 있던 창은 앞 판의 것이라 다시 열어야 한다.
        lines.delete(line);
        line.end();
        for (const old of lines) old.send({ replaced: null });
        return void leave();
      }
      speakIn(hello.language);
      login.refresh();
      line.send({ welcome: true });
      desk = openDesk(backbone, { project: hello.project ?? undefined, write: line.send });
      desks.add(desk);
      resting = false;
      void desk.follow(backbone.read()).catch(complain("could not read the work list"));
      if (!going) next(WATCHED);
    },
    gone() {
      lines.delete(line);
      desk?.close();
      if (desk) desks.delete(desk);
    },
  };
}

try {
  adoptOldSettings();
} catch (e) {
  complain("could not carry over the settings")(e);
}
let closeGate: (() => void) | undefined;
try {
  closeGate = await openGate(dir, meet);
} catch (e) {
  complain("could not open the door to the app's window")(e);
  release();
  process.exit(1);
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void leave());
// 띄운 터미널이 닫혀도 계속 돈다.
process.on("SIGHUP", () => {});

next(WATCHED);
/** 다 넣고 오래된 worktree를 치운다. 백본은 며칠씩 돌 수 있다. */
const tidy = () => void backbone.crew.copies.tidy().catch(complain("could not clear old copies"));
tidy();
setInterval(tidy, 6 * 3_600_000);
