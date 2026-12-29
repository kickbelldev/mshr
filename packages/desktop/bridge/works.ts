/**
 * 왼쪽 목록: 프로젝트마다 그 일들. msh의 작업 목록(mshr_map_runs)에 앱에서 맡긴 요청(requests.ts)을 합친다.
 * 상태와 문구는 지도 화면의 작업 목록(packages/ui/app/runs.tsx)과 같다.
 * 여기서 더하는 것은 세 가지다: 어느 프로젝트의 일인지, 아직 계획이 없는 요청, 그리고 리드가 사용자를 기다리거나 멈춘 일.
 */
import { projectsOf, type Project, type Work } from "@mshr/core";
import { paths as icons } from "../../ui/app/icons.js";
import { base, oneLine, projectLabels, runName } from "../../ui/app/format.js";
import type { Phase } from "../../ui/app/phase.js";
import { ago, detailOf, GROUPS, LOOK } from "../../ui/app/runs.js";
import type { MapTarget, RunItem } from "../../ui/src/contract.js";
import { placeOfWork, whereIs, type Lead } from "./requests.js";
import { say } from "./words.js";

/** 보고 있는 일: 어느 프로젝트의 어느 그래프, 지난 실행이면 그 계획까지. */
export type Place = Required<Pick<MapTarget, "cwd" | "graph">> & Pick<MapTarget, "plan">;
export const keyOf = ({ cwd, graph, plan }: Place) => [cwd, graph, plan ?? ""].join("\0");
export function placeOf(key: string): Place {
  const [cwd, graph, plan] = key.split("\0") as [string, string, string];
  return { cwd, graph, ...(plan ? { plan } : {}) };
}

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
  /** 단계마다 작업들의 상태: 어디까지 갔는지 보이는 작은 지도 */
  track: Phase[][];
  when: string;
  tone: Phase; look: string; icon: string;
  /** 에이전트나 명령이 돌고 있어 치우거나 지울 수 없다. */
  busy: boolean;
  archived: boolean;
  /** 앱이 기록을 갖고 있어 지울 수 있다. 저장소의 .mshr/에 있는 지도는 앱이 지우지 않는다. */
  own: boolean;
  /** 아직 사용자의 폴더에 넣지 않은 것이 있다. */
  unsaved: boolean;
  /** 사용자를 불러야 하는 까닭. 새로 생기거나 바뀌면 알린다 (notices.ts). */
  call?: Call;
}

/** id: 같은 까닭으로 두 번 알리지 않게 구별하는 글. what: 알림의 제목에 붙일 상태. says: 그 아래 적을 말. */
export interface Call { id: string; what: string; says: string }

/** kind: 프로젝트와 상관없이 사용자를 기다리는 일(you), 프로젝트 하나, 어느 프로젝트에도 속하지 않은 일(loose). */
export interface Group { id: string; kind: "you" | "project" | "loose"; title: string; works: Entry[]; more: number; wide: boolean; archive: Archive | null }
/** 치워 둔 일들. 접혀 있으면 works에는 보고 있는 것만 있다. */
export interface Archive { count: number; works: Entry[]; open: boolean }
/** 치워 둔 일을 펼친 묶음 (Board.wide) */
export const archiveOf = (id: string) => `archive/${id}`;

/**
 * 리드가 쉬고 있어 사용자가 손을 써야 하는가.
 * review: 계획을 세우고 사용자가 시작하라고 하기를 기다린다. stalled: 할 일이 남았는데 리드가 멈췄다.
 * draft: 새 스킬을 써 두고 사용자가 읽기를 기다린다.
 * 사용자의 답을 기다리거나, 리드가 할 말을 마친 뒤 명령 작업이 도는 동안 쉬는 것은 정상이다.
 * 리드가 중간에 죽었으면 맡아 둔 작업도 함께 멈췄으므로 도는 것으로 적혀 있어도 멈춘 것이다.
 */
export type Halt = "review" | "draft" | "stalled";
export function haltOf(lead: Lead, run?: RunItem, draft?: string): Halt | undefined {
  if (lead.state === "working") return undefined;
  if (draft) return "draft";
  if (!run) return lead.state === "stopped" ? "stalled" : undefined;
  if (lead.review && lead.state === "done" && untouched(run)) return "review";
  return run.state === "waiting" || (run.state === "working" && lead.state !== "done") ? "stalled" : undefined;
}
const untouched = (run: RunItem) => run.stages.flat().every((phase) => phase !== "working" && phase !== "done" && phase !== "failed");
const HALTED: Record<Halt, { detail: () => string; look: keyof typeof LOOK }> = {
  review: { detail: () => say("Look over the plan, then start it"), look: "user" },
  draft: { detail: () => say("Read the new skill, then save it"), look: "user" },
  stalled: { detail: () => say("The lead agent stopped before finishing"), look: "stopped" },
};

/**
 * 일이 지금 어떤 상태인가. 지도는 태스크만 보므로, 다 끝났거나 실패한 뒤에 리드가 다시 일하고 있으면 도는 것이다.
 * 사용자의 답을 기다리는 것은 리드가 돌고 있어도 그대로다.
 */
export const stateOf = (run: RunItem, lead: Lead | undefined): RunItem["state"] => (lead?.state === "working" && run.state !== "user" ? "working" : run.state);

/** 앱 밖에서 하는 일은 거기서 결과를 보므로 물음만 알린다. */
function callOf(run: RunItem, halt: Halt | undefined, entry: Pick<Entry, "detail">, lead: Lead | undefined): Call | undefined {
  if (run.past) return undefined;
  if (halt) return { id: halt, what: say(LOOK.user[2]), says: entry.detail };
  if (run.state === "user") return { id: `user:${run.detail ?? ""}`, what: say(LOOK.user[2]), says: entry.detail };
  if (!lead || (run.state !== "done" && run.state !== "failed")) return undefined;
  return { id: run.state, what: say(LOOK[run.state][2]), says: run.state === "done" && lead.said ? oneLine(lead.said) : entry.detail };
}

/** 한 단계에 나란히 그리는 막대 수. 더 많으면 급한 상태부터 하나씩, 남는 자리는 가장 많은 상태로 채운다. */
const TRACK_MAX = 3;
const URGENT: Phase[] = ["user", "failed", "working", "blocked", "queued", "lead", "member", "pending", "done"];
export function trackOf(stages: Phase[][]): Phase[][] {
  return stages.map((stage) => {
    if (stage.length <= TRACK_MAX) return stage;
    const count = (phase: Phase) => stage.filter((p) => p === phase).length;
    const present = URGENT.filter(count).slice(0, TRACK_MAX);
    const most = [...present].sort((a, b) => count(b) - count(a))[0]!;
    return URGENT.flatMap((phase) => (!present.includes(phase) ? [] : Array<Phase>(phase === most ? TRACK_MAX - present.length + 1 : 1).fill(phase)));
  });
}

/** 제목이 없으면 맡긴 말의 첫 줄로 부른다. */
export const titleOf = (text = "") => text.trim().split("\n")[0]!;

/** 계획이 생기기 전의 요청을 목록의 한 줄로. */
function unplanned(lead: Lead): RunItem {
  const at = new Date(lead.at).toISOString();
  return {
    ...placeOfWork(lead), planId: "", title: titleOf(lead.text), startedAt: at, updatedAt: at, state: lead.state, done: 0, total: 0, stages: [],
    detail: lead.state === "working" ? (lead.setup ? say("Setting up…") : lead.makes ? say("Writing a skill…") : say("Planning…")) : lead.said,
  };
}

/** 작업의 지도가 보고 있는 그 지도인가. 다시 계획한 그래프의 지난 실행도 같은 작업이다. */
const isAt = (work: Work, { cwd, graph }: Pick<Place, "cwd" | "graph">) => {
  const place = placeOfWork(work);
  return place.cwd === cwd && place.graph === graph;
};
export const workOf = <W extends Work>(works: W[], at: Place): W | undefined => works.find((work) => isAt(work, at));
export const leadOf = (leads: Lead[], at: Place) => at.plan ? undefined : workOf(leads, at);
export const runOf = (runs: RunItem[], at: Pick<Place, "cwd" | "graph">) => runs.find((run) => run.cwd === at.cwd && run.graph === at.graph && !run.past);

/**
 * 어느 프로젝트의 일인가. 작업에 적힌 프로젝트가 먼저다. 터미널에서 만든 지도처럼 적힌 것이 없거나 그 프로젝트가 지워졌으면
 * 일하는 폴더를 등록한 프로젝트로 보고, 그런 프로젝트도 없으면 어디에도 속하지 않는다.
 */
export function homeOf(at: Place, works: Work[], projects: Project[]): Project | undefined {
  const work = workOf(works, at);
  return projects.find((project) => project.id === work?.project) ?? projectsOf(work?.folders[0] ?? at.cwd, projects)[0];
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
  /** 찾는 말. 있으면 치워 둔 것까지 맞는 일만 보인다. */
  find?: string;
}

const plainly = (text: string) => text.normalize("NFC").toLowerCase();

export function groupsOf({ runs, leads, works, projects, wide, at, now, draftOf, find = "" }: Board): Group[] {
  const items = [...runs, ...leads.filter((lead) => !runOf(runs, placeOfWork(lead))).map(unplanned)]
    // 갱신될 때마다 자리가 바뀌지 않게 시작한 순서로 둔다.
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // 따로 고치는 일도 사용자가 맡긴 폴더의 이름으로 부른다.
  const foldersOf = (item: RunItem) => workOf(works, item)?.folders ?? [item.cwd];
  const paths = [...new Set([...items.flatMap(foldersOf), ...works.flatMap((work) => work.folders)])];
  const labels = new Map(projectLabels(paths).map((label, i) => [paths[i]!, label]));
  // 같은 폴더의 지도가 여럿이어도 폴더는 한 번만 찾는다.
  const byFolder = new Map([...new Set(items.map((item) => foldersOf(item)[0]!))].map((folder) => [folder, projectsOf(folder, projects)[0]]));

  const words = plainly(find).split(/\s+/).filter(Boolean);
  const you: Entry[] = [];
  const homes = new Map<string, { entry: Entry; ended: boolean }[]>([...projects.map((project) => [project.id, []] as [string, []]), ["", []]]);
  for (const run of items) {
    const place: Place = { cwd: run.cwd, graph: run.graph, ...(run.past ? { plan: run.planId } : {}) };
    const lead = leadOf(leads, place);
    const state = stateOf(run, lead);
    // 끝난 뒤에 다시 시킨 일의 결과는 아직 지난 것이다.
    const item: RunItem = state === run.state ? run : { ...run, state, detail: say("Working on it") };
    const work = workOf(works, place);
    const halt = lead && haltOf(lead, runOf(runs, place), draftOf?.(lead));
    const section = halt ? "Needs you" : GROUPS.find(([, belongs]) => belongs(item, now))![0];
    const [tone, icon] = LOOK[halt ? HALTED[halt].look : item.state];
    const home = projects.find((project) => project.id === work?.project) ?? byFolder.get(foldersOf(item)[0]!);
    const waits = section === "Needs you";
    const folders = foldersOf(item);
    const where = folders.map((folder) => labels.get(folder) ?? base(folder)).join(", ");
    // 옮기기만 한 지도의 작업에는 맡긴 글이 없다.
    const title = oneLine((!item.past && work?.title) || item.title || titleOf(work?.text) || runName(item, item.cwd));
    const spot = waits ? home?.name ?? where : !home || folders.length !== home.folders.length ? where : "";
    // 끝났어도 사용자가 넣어야 자기 폴더에서 볼 수 있다.
    const apart = item.state === "done" && lead && whereIs(lead)?.at === "copy";
    const entry: Entry = {
      key: keyOf(place), project: home?.id ?? "", title,
      // 끝났으면 리드의 보고가 마지막 작업의 결과보다 낫다.
      detail: halt ? HALTED[halt].detail() : apart ? say("Done, not in your folder yet") : (item.state === "done" && lead?.said && oneLine(lead.said)) || detailOf(item),
      // 이름 없는 지도는 폴더 이름이 제목이라 같은 말을 두 번 적지 않는다.
      place: spot === title ? "" : spot,
      track: trackOf(item.stages), when: ago(item.updatedAt, now), tone: tone as Phase, look: icon, icon: icons[icon],
      // 리드가 죽었으면 맡아 둔 태스크도 함께 멈췄다.
      busy: !halt && (lead?.state === "working" || (lead?.state !== "stopped" && item.stages.flat().includes("working"))),
      archived: !!work?.archived, own: !!work && !work.graph, unsaved: !!lead && whereIs(lead)?.at === "copy",
    };
    if (words.length && !words.every((word) => plainly([title, work?.text, entry.detail, ...folders].join("\n")).includes(word))) continue;
    if (!entry.archived) entry.call = callOf(item, halt, entry, lead);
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
    return { id, kind, title, works: shown, more: all.length - shown.length, wide: wide.has(id) && !words.length && ended > ENDED_SHOWN, archive };
  };
  const loose = group("", "loose", projects.length ? say("No project") : say("Recent"));
  return [
    ...(you.length ? [{ id: "you", kind: "you" as const, title: say("Needs you"), works: you, more: 0, wide: false, archive: null }] : []),
    ...projects.map((project) => group(project.id, "project", project.name)),
    ...(loose.works.length || loose.archive ? [loose] : []),
  ].filter((one) => !words.length || one.works.length || one.archive);
}
