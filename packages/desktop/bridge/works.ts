/**
 * 왼쪽 목록. msh의 작업 목록(mshr_map_runs)에 앱에서 맡긴 요청(requests.ts)을 합친다. 요청의 그래프는 이름으로 짝을 찾는다.
 * 상태, 묶음, 문구는 지도 화면의 작업 목록(packages/ui/app/runs.tsx)과 같다.
 * 여기서 더하는 것은 두 가지다: 아직 계획이 없는 요청, 그리고 리드가 사용자를 기다리거나 멈춘 일.
 */
import { paths as icons } from "../../ui/app/icons.js";
import { base, oneLine, projectLabels, runName } from "../../ui/app/format.js";
import type { Phase } from "../../ui/app/phase.js";
import { ago, detailOf, GROUPS, LOOK } from "../../ui/app/runs.js";
import type { MapTarget, RunItem } from "../../ui/src/contract.js";
import type { Lead } from "./requests.js";

/** 보고 있는 일: 어느 프로젝트의 어느 그래프, 지난 실행이면 그 계획까지. */
export type Place = Required<Pick<MapTarget, "cwd" | "graph">> & Pick<MapTarget, "plan">;
export const keyOf = ({ cwd, graph, plan }: Place) => [cwd, graph, plan ?? ""].join("\0");
export function placeOf(key: string): Place {
  const [cwd, graph, plan] = key.split("\0") as [string, string, string];
  return { cwd, graph, ...(plan ? { plan } : {}) };
}

export interface Work {
  key: string;
  title: string;
  /** 상태에 관한 한 줄: 물은 말, 도는 작업, 실패 이유, 마지막 결과 */
  detail: string;
  project: string;
  /** 단계마다 작업들의 상태: 어디까지 갔는지 보이는 작은 지도 */
  track: Phase[][];
  when: string;
  tone: Phase; look: string; icon: string;
}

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
const HALTED: Record<Halt, { detail: string; look: keyof typeof LOOK }> = {
  review: { detail: "Look over the plan, then start it", look: "user" },
  draft: { detail: "Read the new skill, then save it", look: "user" },
  stalled: { detail: "The lead agent stopped before finishing", look: "stopped" },
};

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

/** 계획이 생기기 전의 요청을 목록의 한 줄로. */
function unplanned(lead: Lead): RunItem {
  const at = new Date(lead.at).toISOString();
  return {
    cwd: lead.cwd, graph: lead.name, planId: "", title: lead.text, startedAt: at, updatedAt: at, state: lead.state, done: 0, total: 0, stages: [],
    detail: lead.state === "working" ? (lead.makes ? "Writing a skill…" : "Planning…") : lead.said,
  };
}

export const leadOf = (leads: Lead[], at: Place) => at.plan ? undefined : leads.find((lead) => lead.cwd === at.cwd && lead.name === at.graph);
export const runOf = (runs: RunItem[], at: Place) => runs.find((run) => run.cwd === at.cwd && run.graph === at.graph && !run.past);

export function worksOf(runs: RunItem[], leads: Lead[], now: number, draftOf: (lead: Lead) => string | undefined = () => undefined): { title: string; works: Work[] }[] {
  const items = [...runs, ...leads.filter((lead) => !runOf(runs, { cwd: lead.cwd, graph: lead.name })).map(unplanned)]
    // 갱신될 때마다 자리가 바뀌지 않게 시작한 순서로 둔다.
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const cwds = [...new Set(items.map((item) => item.cwd))];
  const labels = new Map(projectLabels(cwds).map((label, i) => [cwds[i]!, label]));
  const groups = new Map(GROUPS.map(([title]) => [title, [] as Work[]]));
  for (const item of items) {
    const place: Place = { cwd: item.cwd, graph: item.graph, ...(item.past ? { plan: item.planId } : {}) };
    const lead = leadOf(leads, place);
    const halt = lead && haltOf(lead, runOf(runs, place), draftOf(lead));
    const [group] = halt ? GROUPS[0]! : GROUPS.find(([, belongs]) => belongs(item, now))!;
    const [tone, icon] = LOOK[halt ? HALTED[halt].look : item.state];
    groups.get(group)!.push({
      key: keyOf(place),
      title: oneLine(item.title ?? leadOf(leads, { ...place, plan: undefined })?.text ?? runName(item, item.cwd)),
      // 끝났으면 리드의 보고가 마지막 작업의 결과보다 낫다.
      detail: halt ? HALTED[halt].detail : (item.state === "done" && lead?.said && oneLine(lead.said)) || detailOf(item),
      project: labels.get(item.cwd) ?? base(item.cwd), track: trackOf(item.stages),
      when: ago(item.updatedAt, now), tone: tone as Phase, look: icon, icon: icons[icon],
    });
  }
  return [...groups].filter(([, works]) => works.length > 0).map(([title, works]) => ({ title, works }));
}
