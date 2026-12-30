/** 왼쪽 목록과, 앱 어디서나 고르는 것(프로젝트, 폴더, 에이전트, 스킬, 설정). 목록을 읽을 때 끝난 일을 거두고 알릴 일을 찾는다. */
import { physical, projectRoot } from "@mshr/core";
import { amendWork, isLoose, listProjects, listWorks, placeOfWork, projectsOf, workGraph, workIdOf } from "@mshr/project";
import { oneLine } from "../../../../ui/app/format.js";
import { providerOf } from "../../../../ui/app/providers.js";
import { MAP_RUNS_TOOL, type MapResult } from "../../../../ui/src/contract.js";
import type { Actions, App, Replied } from "../../app.js";
import type { AgentName, Model } from "../../entities/agent/agents.js";
import { Agents } from "../../entities/agent/installed.js";
import { WORKS_MAX, type Lead } from "../../entities/lead/leads.js";
import { keyOf, placeOf, workOf } from "../../entities/work/place.js";
import { labeled, type Labeled } from "../../here.js";
import { openersIn, type Opener } from "../../lib/openers.js";
import { archiveOf, groupsOf, type Entry, type Group } from "./groups.js";
import { Notices, type News } from "./notices.js";

/** 왼쪽 목록과, 새 요청이나 프로젝트 화면에서 고를 것. first: 고르지 않았을 때의 프로젝트. folders: 최근에 쓴 폴더. */
export interface Desk<Projects, Shelf, Settings, Booked> {
  groups: Group[]; at: string;
  /** 예약과, 예약이 맡긴 일. 목록에서 접혀 있어도 여기에는 있다. */
  booked: Booked; runs: Entry[];
  projects: Projects; first: string | null; folders: Labeled[];
  agents: { name: AgentName; label: string; logo: string; ready: boolean; models: Model[] }[];
  openers: Opener[]; shelf: Shelf; settings: Settings;
}
export type BoardOutput<Projects, Shelf, Settings, Booked> =
  | { desk: Desk<Projects, Shelf, Settings, Booked> }
  /** 사용자를 불러야 할 일이 새로 생겼거나, 더는 부를 일이 아니다. */
  | { news: News }
  /** 작업을 옮겼는데, 그 작업이 쓰는 폴더 가운데 옮긴 프로젝트에 없는 것이 있다. */
  | { moved: { project: string; name: string; missing: Labeled[] } }
  | Replied;
export interface BoardCommands {
  open: { key: string };
  /** 맞는 일만 보인다. 비우면 모두 보인다. */
  find: { text: string };
  /** 목록에서 한 묶음의 끝난 일이나 치워 둔 일을 모두 펼치거나 접는다. */
  more: { id: string };
  /** 작업을 프로젝트로 옮긴다. */
  move: { key: string; project: string };
  /** 작업의 이름을 짓는다. 비우면 원래대로 부른다. */
  rename: { key: string; title: string };
  /** 작업을 목록에서 치워 두거나 되돌린다. */
  archive: { key: string; on: boolean };
  /** 작업을 기록과 worktree까지 지운다. */
  erase: { key: string };
}

/** 목록에 함께 싣는 것과, 목록을 읽다가 다른 기능에 시키는 것. */
interface Parts<Projects, Shelf, Settings, Booked> {
  projects: () => Promise<Projects>;
  shelf: (folders: string[]) => Shelf;
  settings: () => Settings;
  booked: () => Booked;
  /** 방금 끝난 일 */
  finished: (id: string) => Promise<void>;
  /** 보던 일의 지도가 바뀌었다. */
  refresh: () => void;
  /** 보던 일이 지워졌다. */
  stop: () => void;
  /** 목록을 보낸 뒤 */
  after: () => Promise<void>;
}

/** 예약 하나의 화면에 보일, 맡긴 일의 수 */
const RUNS_SHOWN = 20;

/** given: 앱을 열 때 받은 폴더. */
export function boardFeature<Projects, Shelf, Settings, Booked extends { cards: { id: string; project: string; text: string }[] }>({ here, leads, env, send, sendNew, fail, open, compare, paint, list: reread }: App<BoardOutput<Projects, Shelf, Settings, Booked>>, call: (name: string, args: object) => Promise<unknown>, given: string | undefined, parts: Parts<Projects, Shelf, Settings, Booked>) {
  const agents = new Agents(env);
  const notices = new Notices();
  const wide = new Set<string>();
  let find = "";
  let desk: Desk<Projects, Shelf, Settings, Booked> | undefined;

  const board = () => ({ runs: here.runs, leads: here.leads, works: here.works, projects: here.projects, wide, at: keyOf(here.at), now: Date.now(), draftOf: here.draftOf, clashed: (lead: Lead) => !!here.clashes.of(lead) });
  /** 접힌 것까지 모두 펼친 목록. */
  const all = () => {
    const ids = ["", ...here.projects.map(({ id }) => id)];
    return groupsOf({ ...board(), wide: new Set([...ids, ...ids.map(archiveOf)]) });
  };
  /** 예약마다 그동안 맡긴 일. 최근 것부터. */
  function runs(cards: { id: string }[]): Entry[] {
    if (!cards.length) return [];
    const entries = all().flatMap(({ works, archive }) => [...works, ...archive?.works ?? []]);
    // 사용자를 기다리는 일도 제자리에 오게, 맡긴 차례(작업의 id)로 다시 놓는다.
    const order = new Map(here.works.map((work, i) => [keyOf(placeOfWork(work)), i]));
    return cards.flatMap(({ id }) => entries.filter((entry) => entry.schedule === id && order.has(entry.key)).sort((a, b) => order.get(a.key)! - order.get(b.key)!).slice(0, RUNS_SHOWN));
  }
  /** 목록이 바뀌었으면 보낸다. */
  function post() {
    if (!desk) return;
    const { cards } = desk.booked;
    desk = { ...desk, groups: groupsOf({ ...board(), schedules: cards, find }), runs: runs(cards), at: keyOf(here.at) };
    sendNew({ desk });
  }

  /** 실행과 작업, 리드를 다시 읽고, 그 사이 끝난 일을 거둔다. */
  async function read() {
    await leads.deliver().catch(() => {});
    const runs = ((await call(MAP_RUNS_TOOL, {})) as MapResult).structuredContent?.runs;
    // 읽지 못했으면 지난 목록을 그대로 둔다.
    here.runs = runs ?? here.runs;
    here.projects = listProjects();
    const load = () => {
      here.works = listWorks(WORKS_MAX);
      here.leads = leads.list(here.works);
    };
    load();
    let ended = false;
    for (const lead of here.leads) if (here.isOver(lead) && await leads.settle(lead.id)) {
      ended = true;
      await parts.finished(lead.id);
    }
    if (ended) load();
  }

  /** 최근에 쓴 폴더. 앱을 열 때 받은 것이 맨 앞이다. */
  function recent(opened: string | undefined): string[] {
    return [...new Set([
      ...(opened ? [opened] : []),
      ...here.runs.filter((run) => !workIdOf(run.graph)).map((run) => run.cwd),
      ...here.works.filter((work) => !isLoose(work)).flatMap((work) => work.folders),
    ])];
  }

  /** 목록을 다시 읽는다. 보던 일이 바뀌었으면 지도도 바로 읽어 목록과 지도가 다른 말을 하지 않게 한다. */
  async function list() {
    const had = here.run?.updatedAt;
    const seen = () => JSON.stringify([here.lead, here.lead?.talk(), here.lead && here.draftOf(here.lead), here.home, here.work?.title]);
    const before = seen();
    await read();
    // 치운 worktree를 다시 만들면 일하는 자리가 바뀐다.
    const moved = here.works.find((work) => !work.graph && workGraph(work.id) === here.at.graph);
    if (moved && placeOfWork(moved).cwd !== here.at.cwd) open({ ...here.at, cwd: placeOfWork(moved).cwd });
    const opened = given && physical(given);
    const folders = recent(opened || undefined);
    const shelf = parts.shelf(folders);
    if (!here.at.cwd) {
      const root = given && projectRoot(given);
      const first = here.runs.find((run) => !run.past && !workOf(here.works, run)?.archived && (!root || run.cwd === root));
      if (first) open({ cwd: first.cwd, graph: first.graph });
    } else {
      if (here.run?.updatedAt !== had) parts.refresh();
      if (seen() !== before) paint();
    }
    const { projects } = here;
    const last = here.works.find((work) => projects.some(({ id }) => id === work.project))?.project;
    desk = {
      groups: [], at: "", booked: parts.booked(), runs: [],
      projects: await parts.projects(),
      first: (opened && projectsOf(opened, projects)[0]?.id) || last || projects.at(-1)?.id || null,
      folders: labeled(folders),
      agents: (await agents.list()).map(({ name, ready, models }) => ({ name, ready, models, ...providerOf(name)! })),
      openers: openersIn(await env),
      shelf,
      settings: parts.settings(),
    };
    post();
    await parts.after();
    // 오래전에 시작한 일은 끝나면서 접힌다. 접힌 일도 알린다.
    const news = notices.read(groupsOf({ ...board(), wide: new Set(["", ...here.projects.map(({ id }) => id)]) }));
    if (news.show.length || news.gone.length) send({ news });
  }

  const actions: Actions<BoardCommands> = {
    open: ({ key }) => { open(placeOf(key)); void reread().then(compare); },
    find: ({ text }) => { find = text; post(); },
    more: ({ id }) => { if (!wide.delete(id)) wide.add(id); post(); },
    move: ({ key, project }) => {
      const to = here.projects.find(({ id }) => id === project);
      if (!to) return;
      const work = here.workAt(placeOf(key), to.id);
      const missing = labeled(isLoose(work) ? [] : work.folders).filter(({ path }) => !to.folders.includes(path));
      void reread().then(() => missing.length && send({ moved: { project: to.id, name: to.name, missing } }));
    },
    rename: ({ key, title }) => { amendWork(here.workAt(placeOf(key)).id, { title: oneLine(title) || undefined }); void reread(); },
    archive: ({ key, on }) => { amendWork(here.workAt(placeOf(key)).id, { archived: on || undefined }); void reread(); },
    erase: ({ key }) => {
      const work = workOf(here.works, placeOf(key));
      if (!work || work.graph) return;
      leads.remove(work.id).then(() => {
        // 보던 일이면 남은 일 가운데 하나를 연다.
        if (workOf([work], here.at)) {
          parts.stop();
          here.leave();
        }
      }, fail).then(reread).then(paint);
    },
  };
  return { actions, list };
}
