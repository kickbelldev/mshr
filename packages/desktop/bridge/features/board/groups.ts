/**
 * 왼쪽 목록: 프로젝트마다 그 일들. msh의 작업 목록(mshr_map_runs)에 앱에서 맡긴 요청(entities/lead)을 합친다.
 * 상태와 문구는 지도 화면의 작업 목록(packages/ui/app/runs.tsx)과 같다.
 * 여기서 더하는 것은 세 가지다: 어느 프로젝트의 일인지, 아직 계획이 없는 요청, 그리고 리드가 사용자를 기다리거나 멈춘 일.
 */
import { isLoose, placeOfWork, projectFinder, type Project, type Work } from "@mshr/project";
import { paths as icons } from "../../../../ui/app/icons.js";
import { base, oneLine, projectLabels, runName } from "../../../../ui/app/format.js";
import type { Phase } from "../../../../ui/app/phase.js";
import { ago, detailOf, GROUPS, LOOK } from "../../../../ui/app/runs.js";
import type { RunItem } from "../../../../ui/src/contract.js";
import type { Lead } from "../../entities/lead/leads.js";
import { toolName } from "../../entities/agent/tool-name.js";
import { dollars } from "../../entities/work/cost.js";
import { findersIn, keyOf, type Place } from "../../entities/work/place.js";
import { haltOf, isBusy, stateOf, whereIs, type Halt } from "../../entities/work/state.js";
import { nameOf, titleOf } from "../../entities/work/title.js";
import { say } from "../../lib/words.js";

/** 목록의 한 줄. */
export interface Entry {
  key: string;
  title: string;
  /** 상태에 관한 한 줄: 물은 말, 도는 작업, 실패 이유, 마지막 결과 */
  detail: string;
  /** 속한 프로젝트의 id. 없으면 "" */
  project: string;
  /** 묶음의 제목만으로 알 수 없을 때, 어느 프로젝트나 폴더의 일인지 */
  place: string;
  /** 사용자가 맡긴 폴더의 경로. 따로 고치는 일이면 key의 자리와 다르다. 폴더 없이 맡겼으면 비어 있다. */
  folders: string[];
  /** 태스크 가운데 끝난 것의 비율. 계획이 아직 없으면 없다. */
  share?: number;
  when: string;
  tone: Phase; look: string; icon: string;
  /** 에이전트나 명령이 돌고 있어 치우거나 지울 수 없다. */
  busy: boolean;
  archived: boolean;
  /** 앱이 기록을 갖고 있어 지울 수 있다. 저장소의 .mshr/에 있는 지도는 앱이 지우지 않는다. */
  own: boolean;
  /** 아직 사용자의 폴더에 넣지 않은 것이 있다. */
  unsaved: boolean;
  /** 폴더 없이 맡긴 일이라, 지우면 만든 것도 사라진다. */
  loose: boolean;
  /** 이 일을 맡긴 예약의 id */
  schedule?: string;
  /** 사용자를 불러야 하는 까닭. 새로 생기거나 바뀌면 알린다 (notices.ts). */
  call?: Call;
}

/** id: 같은 까닭으로 두 번 알리지 않게 구별하는 글. what: 알림의 제목에 붙일 상태. says: 그 아래 적을 말. */
export interface Call { id: string; what: string; says: string }

/** kind: 프로젝트와 상관없이 사용자를 기다리는 일(you), 프로젝트 하나, 어느 프로젝트에도 속하지 않은 일(loose). schedules: 거기 속한 예약의 id. */
export interface Group { id: string; kind: "you" | "project" | "loose"; title: string; schedules: string[]; works: Entry[]; more: number; wide: boolean; archive: Archive | null }
/** 치워 둔 일들. 접혀 있으면 works에는 보고 있는 것만 있다. */
export interface Archive { count: number; works: Entry[]; open: boolean }
/** 치워 둔 일을 펼친 묶음 (Board.wide) */
export const archiveOf = (id: string) => `archive/${id}`;

const HALTED: Record<Halt, { detail: (lead: Lead) => string; look: keyof typeof LOOK }> = {
  tool: { detail: (lead) => say("Wants to use a tool: {service}", { service: toolName(lead.asking![0]!.tool).service }), look: "user" },
  review: { detail: () => say("Look over the plan, then start it"), look: "user" },
  draft: { detail: () => say("Read the new skill, then save it"), look: "user" },
  capped: { detail: (lead) => say("Reached the cost limit of {limit}", { limit: dollars(lead.limit!) }), look: "user" },
  stalled: { detail: () => say("The lead agent stopped before finishing"), look: "stopped" },
};

/** 앱 밖에서 하는 일은 거기서 결과를 보므로 물음만 알린다. */
function callOf(run: RunItem, halt: Halt | undefined, entry: Pick<Entry, "detail">, lead: Lead | undefined): Call | undefined {
  if (run.past) return undefined;
  if (halt) return { id: halt === "tool" ? `tool:${lead!.asking!.map(({ id }) => id).join()}` : halt, what: say(LOOK.user[2]), says: entry.detail };
  if (run.state === "user") return { id: `user:${run.detail ?? ""}`, what: say(LOOK.user[2]), says: entry.detail };
  if (!lead || (run.state !== "done" && run.state !== "failed")) return undefined;
  return { id: run.state, what: say(LOOK[run.state][2]), says: run.state === "done" && lead.said ? oneLine(lead.said) : entry.detail };
}

/** 계획이 생기기 전의 요청을 목록의 한 줄로. */
function unplanned(lead: Lead): RunItem {
  const at = new Date(lead.at).toISOString();
  return {
    ...placeOfWork(lead), planId: "", title: titleOf(lead.text), startedAt: at, updatedAt: at, state: lead.state, done: 0, total: 0, stages: [],
    detail: lead.state === "working" ? (lead.setup ? say("Setting up…") : lead.makes ? say("Writing a skill…") : lead.review ? say("Planning…") : say("Working on it")) : lead.said,
  };
}

/** 프로젝트마다 늘 보이는 끝난 일의 수. 나머지는 펼쳐야 보인다. */
const ENDED_SHOWN = 5;

export interface Board {
  runs: RunItem[]; leads: Lead[]; works: Work[]; projects: Project[];
  /** 끝난 일까지 모두 펼친 묶음 */
  wide: Set<string>;
  /** 보고 있는 일. 접혀 있어도 보인다. */
  at: string;
  now: number;
  /** 이 일이 쓰고 사용자가 아직 읽지 않은 스킬 */
  draftOf?: (lead: Lead) => string | undefined;
  /** 반영하려 했더니 사용자도 같은 파일을 고쳐서 하지 못한 일 */
  clashed?: (lead: Lead) => boolean;
  /** 때를 기다리는 예약 */
  schedules?: { id: string; project: string; text: string }[];
  /** 찾는 말. 있으면 치워 둔 것까지 맞는 일만 보인다. */
  find?: string;
}

const plainly = (text: string) => text.normalize("NFC").toLowerCase();

export function groupsOf({ runs, leads, works, projects, wide, at, now, draftOf, clashed, schedules = [], find = "" }: Board): Group[] {
  const { workOf, leadOf, runOf } = findersIn({ works, leads, runs });
  const items = [...runs, ...leads.filter((lead) => !runOf(placeOfWork(lead))).map(unplanned)]
    // 갱신될 때마다 자리가 바뀌지 않게 시작한 순서로 둔다.
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // 따로 고치는 일도 사용자가 맡긴 폴더의 이름으로 부른다.
  const foldersOf = (item: RunItem) => workOf(item)?.folders ?? [item.cwd];
  const paths = [...new Set([...items.flatMap(foldersOf), ...works.flatMap((work) => work.folders)])];
  const labels = new Map(projectLabels(paths).map((label, i) => [paths[i]!, label]));
  const homeFor = projectFinder(projects);

  const words = plainly(find).split(/\s+/).filter(Boolean);
  const fits = (...texts: (string | undefined)[]) => !words.length || words.every((word) => plainly(texts.join("\n")).includes(word));
  const you: Entry[] = [];
  const homes = new Map<string, { entry: Entry; ended: boolean }[]>([...projects.map((project) => [project.id, []] as [string, []]), ["", []]]);
  for (const run of items) {
    const place: Place = { cwd: run.cwd, graph: run.graph, ...(run.past ? { plan: run.planId } : {}) };
    const lead = leadOf(place);
    const state = stateOf(run, lead);
    // 끝난 뒤에 다시 시킨 일의 결과는 아직 지난 것이다.
    const item: RunItem = state === run.state ? run : { ...run, state, detail: say("Working on it") };
    const work = workOf(place);
    const halt = lead && haltOf(lead, runOf(place), draftOf?.(lead));
    const section = halt ? "Needs you" : GROUPS.find(([, belongs]) => belongs(item, now))![0];
    const [tone, icon] = LOOK[halt ? HALTED[halt].look : item.state];
    const loose = !!work && isLoose(work);
    const home = homeFor(work ?? item.cwd);
    const waits = section === "Needs you";
    const folders = foldersOf(item);
    // 앱이 만든 폴더의 이름은 사용자가 모른다.
    const where = loose ? "" : folders.map((folder) => labels.get(folder) ?? base(folder)).join(", ");
    // 지난 실행은 그때의 계획으로 부른다.
    const title = oneLine(nameOf(item.past && work ? { ...work, title: undefined } : work, item.title) || runName(item, item.cwd));
    const spot = waits ? home?.name ?? where : loose ? "" : !home || folders.length !== home.folders.length ? where : "";
    // 끝났어도 사용자가 넣어야 자기 폴더에서 볼 수 있다.
    const apart = item.state === "done" && lead && whereIs(lead)?.at === "copy";
    const entry: Entry = {
      key: keyOf(place), project: home?.id ?? "", title,
      // 끝났으면 리드의 보고가 마지막 작업의 결과보다 낫다.
      detail: halt ? HALTED[halt].detail(lead) : apart ? (clashed?.(lead) ? say("Not applied: you changed the same files") : say("Done, not in your folder yet")) : (item.state === "done" && lead?.said && oneLine(lead.said)) || detailOf(item),
      // 이름 없는 지도는 폴더 이름이 제목이라 같은 말을 두 번 적지 않는다.
      place: spot === title ? "" : spot, folders: loose ? [] : folders,
      share: item.total ? item.done / item.total : undefined, when: ago(item.updatedAt, now), tone: tone as Phase, look: icon, icon: icons[icon],
      busy: lead ? isBusy(lead, item) : item.stages.flat().includes("working"),
      archived: !!work?.archived, own: !!work && !work.graph, unsaved: !!lead && whereIs(lead)?.at === "copy", loose, ...(work?.schedule ? { schedule: work.schedule } : {}),
    };
    if (!fits(title, work?.text, entry.detail, ...entry.folders)) continue;
    if (!entry.archived) entry.call = callOf(item, halt, entry, apart && clashed?.(lead) ? { ...lead, said: entry.detail } : lead);
    if (waits && !entry.archived) you.push(entry);
    else homes.get(entry.project)!.push({ entry, ended: section !== "In progress" });
  }

  const group = (id: string, kind: Group["kind"], title: string): Group => {
    let ended = 0;
    const all = homes.get(id)!.filter((one) => !one.entry.archived);
    const put = homes.get(id)!.filter((one) => one.entry.archived);
    const shown = all.filter((one) => !one.ended || ++ended <= ENDED_SHOWN || !!words.length || wide.has(id) || one.entry.key === at).map((one) => one.entry);
    const open = !!words.length || wide.has(archiveOf(id));
    const archive = put.length ? { count: put.length, open, works: put.map((one) => one.entry).filter((entry) => open || entry.key === at) } : null;
    return { id, kind, title, schedules: schedules.filter((one) => one.project === id && fits(one.text)).map((one) => one.id), works: shown, more: all.length - shown.length, wide: wide.has(id) && !words.length && ended > ENDED_SHOWN, archive };
  };
  const loose = group("", "loose", projects.length ? say("No project") : say("Recent"));
  return [
    ...(you.length ? [{ id: "you", kind: "you" as const, title: say("Needs you"), schedules: [], works: you, more: 0, wide: false, archive: null }] : []),
    ...projects.map((project) => group(project.id, "project", project.name)),
    ...(loose.works.length || loose.schedules.length || loose.archive ? [loose] : []),
  ].filter((one) => !words.length || one.works.length || one.schedules.length || one.archive);
}
