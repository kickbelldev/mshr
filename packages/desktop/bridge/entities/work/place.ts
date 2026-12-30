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

type Spot = Pick<Place, "cwd" | "graph">;
const spotKey = ({ cwd, graph }: Spot) => `${cwd}\0${graph}`;
/** 같은 자리에 여럿이면 앞의 것이다. */
const firstAt = <T>(all: T[], spotOf: (one: T) => Spot, at: Spot): T | undefined => all.find((one) => spotKey(spotOf(one)) === spotKey(at));

// 작업의 지도가 보고 있는 그 지도인가. 다시 계획한 그래프의 지난 실행도 같은 작업이다.
export const workOf = <W extends Work>(works: W[], at: Place): W | undefined => firstAt(works, placeOfWork, at);
export const leadOf = (leads: Lead[], at: Place): Lead | undefined => (at.plan ? undefined : workOf(leads, at));
const isNow = (run: RunItem) => !run.past;
export const runOf = (runs: RunItem[], at: Spot): RunItem | undefined => firstAt(runs.filter(isNow), (run) => run, at);

/** 위의 셋과 같은 것을 찾는다. 목록을 만들 때처럼 하나하나 다 찾을 때, 매번 처음부터 뒤지지 않게 한 번 정리해 두고 쓴다. */
export function findersIn({ works, leads, runs }: { works: Work[]; leads: Lead[]; runs: RunItem[] }) {
  const finder = <T>(all: T[], spotOf: (one: T) => Spot) => {
    // 같은 자리면 앞의 것이 남게 뒤에서부터 넣는다.
    const found = new Map(all.map((one) => [spotKey(spotOf(one)), one] as const).reverse());
    return (at: Spot) => found.get(spotKey(at));
  };
  const [workAt, leadAt, runAt] = [finder(works, placeOfWork), finder(leads, placeOfWork), finder(runs.filter(isNow), (run) => run)];
  return { workOf: workAt, leadOf: (at: Place) => (at.plan ? undefined : leadAt(at)), runOf: runAt };
}

/** 어느 프로젝트의 일인가 (@mshr/project의 projectFinder). */
export const homeOf = (at: Place, works: Work[], projects: Project[]): Project | undefined => projectFinder(projects)(workOf(works, at) ?? at.cwd);
