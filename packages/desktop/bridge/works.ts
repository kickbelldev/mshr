/**
 * 왼쪽 목록. msh의 작업 목록(mshr_map_runs)에 앱에서 맡긴 요청(requests.ts)을 합친다. 요청의 그래프는 이름으로 짝을 찾는다.
 * 상태, 묶음, 문구는 지도 화면의 작업 목록(packages/ui/app/runs.tsx)과 같다.
 * 여기서 더하는 것은 두 가지다: 아직 계획이 없는 요청, 그리고 할 일이 남았는데 리드가 멈춘 일.
 */
import { paths as icons } from "../../ui/app/icons.js";
import { base, oneLine, projectLabels, runName } from "../../ui/app/format.js";
import type { Phase } from "../../ui/app/phase.js";
import { providerOf } from "../../ui/app/providers.js";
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
  /** 프로젝트와 끝난 작업 수 */
  meta: string;
  when: string;
  tone: Phase; look: string; icon: string;
  logo?: string;
}

/**
 * 리드가 없어 더 나아가지 못하는가. 사용자의 답을 기다리거나, 리드가 할 말을 마친 뒤 명령 작업이 도는 동안 쉬는 것은 정상이다.
 * 리드가 중간에 죽었으면 맡아 둔 작업도 함께 멈췄으므로 도는 것으로 적혀 있어도 멈춘 것이다.
 */
export function stalled(lead: Lead, run?: RunItem): boolean {
  if (lead.state === "working") return false;
  if (!run) return lead.state === "stopped";
  return run.state === "waiting" || (run.state === "working" && lead.state !== "done");
}

/** 계획이 생기기 전의 요청을 목록의 한 줄로. */
function unplanned(lead: Lead): RunItem {
  const at = new Date(lead.at).toISOString();
  return {
    cwd: lead.cwd, graph: lead.name, planId: "", title: lead.text, startedAt: at, updatedAt: at, state: lead.state, done: 0, total: 0,
    detail: lead.state === "working" ? "Planning…" : lead.said,
  };
}

export const leadOf = (leads: Lead[], at: Place) => at.plan ? undefined : leads.find((lead) => lead.cwd === at.cwd && lead.name === at.graph);
export const runOf = (runs: RunItem[], at: Place) => runs.find((run) => run.cwd === at.cwd && run.graph === at.graph && !run.past);

export function worksOf(runs: RunItem[], leads: Lead[], now: number): { title: string; works: Work[] }[] {
  const items = [...runs, ...leads.filter((lead) => !runOf(runs, { cwd: lead.cwd, graph: lead.name })).map(unplanned)]
    // 갱신될 때마다 자리가 바뀌지 않게 시작한 순서로 둔다.
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const cwds = [...new Set(items.map((item) => item.cwd))];
  const labels = new Map(projectLabels(cwds).map((label, i) => [cwds[i]!, label]));
  const groups = new Map(GROUPS.map(([title]) => [title, [] as Work[]]));
  for (const item of items) {
    const place: Place = { cwd: item.cwd, graph: item.graph, ...(item.past ? { plan: item.planId } : {}) };
    const lead = leadOf(leads, place);
    const lost = !!lead && stalled(lead, runOf(runs, place));
    const [group] = lost ? GROUPS[0]! : GROUPS.find(([, belongs]) => belongs(item, now))!;
    const [tone, icon] = LOOK[lost ? "stopped" : item.state];
    groups.get(group)!.push({
      key: keyOf(place),
      title: oneLine(item.title ?? leadOf(leads, { ...place, plan: undefined })?.text ?? runName(item, item.cwd)),
      // 끝났으면 리드의 보고가 마지막 작업의 결과보다 낫다.
      detail: lost ? "The lead agent stopped before finishing" : (item.state === "done" && lead?.said && oneLine(lead.said)) || detailOf(item),
      meta: [labels.get(item.cwd) ?? base(item.cwd), item.total > 0 && `${item.done} / ${item.total}`].filter(Boolean).join(" · "),
      when: ago(item.updatedAt, now), tone: tone as Phase, look: icon, icon: icons[icon],
      logo: lead && providerOf(lead.agent)?.logo,
    });
  }
  return [...groups].filter(([, works]) => works.length > 0).map(([title, works]) => ({ title, works }));
}
