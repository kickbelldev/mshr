/** 어느 일인가: 작업, 리드, 실행 목록의 한 줄, 화면의 열쇠를 서로 잇는다. */
import { placeOfWork, projectFinder, type Project, type Work } from "@mshr/project";
import type { MapTarget, RunItem } from "../../../../ui/src/contract.js";
import type { Lead } from "../lead/leads.js";

/** 보고 있는 일: 어느 프로젝트의 어느 그래프, 지난 실행이면 그 계획까지. */
export type Place = Required<Pick<MapTarget, "cwd" | "graph">> & Pick<MapTarget, "plan">;
export const keyOf = ({ cwd, graph, plan }: Place) => [cwd, graph, plan ?? ""].join("\0");
export function placeOf(key: string): Place {
  const [cwd, graph, plan] = key.split("\0") as [string, string, string];
  return { cwd, graph, ...(plan ? { plan } : {}) };
}

/** 작업의 지도가 보고 있는 그 지도인가. 다시 계획한 그래프의 지난 실행도 같은 작업이다. */
const isAt = (work: Work, { cwd, graph }: Pick<Place, "cwd" | "graph">) => {
  const place = placeOfWork(work);
  return place.cwd === cwd && place.graph === graph;
};
export const workOf = <W extends Work>(works: W[], at: Place): W | undefined => works.find((work) => isAt(work, at));
export const leadOf = (leads: Lead[], at: Place) => at.plan ? undefined : workOf(leads, at);
export const runOf = (runs: RunItem[], at: Pick<Place, "cwd" | "graph">) => runs.find((run) => run.cwd === at.cwd && run.graph === at.graph && !run.past);

/** 어느 프로젝트의 일인가 (@mshr/project의 projectFinder). */
export const homeOf = (at: Place, works: Work[], projects: Project[]): Project | undefined => projectFinder(projects)(workOf(works, at) ?? at.cwd);
