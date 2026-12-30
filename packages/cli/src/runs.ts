import { type RunSummary, runsOf, Store } from "@mshr/core";
import { listWorks, placesOf, workGraph } from "@mshr/project";
import type { RunItem } from "@mshr/ui";

import { recentProjects } from "./recent.js";

/** 목록에 싣는 실행 수. 오래된 것부터 뺀다. */
const RUNS_MAX = 60;

/**
 * 작업 목록: 최근에 msh를 쓴 프로젝트마다 기본 그래프와 이름 있는 그래프의 실행을, 그리고 앱에서 맡긴 작업(works.ts)의 실행을 모아 최근에 바뀐 것부터 늘어놓는다.
 * 화면이 몇 초마다 다시 읽으므로, 기록이 늘지 않은 그래프는 지난번 결과를 그대로 쓴다.
 * 읽지 못하는 그래프 하나 때문에 나머지를 못 보는 일이 없게 그 그래프만 건너뛴다.
 */
export function createRunsReader(): () => RunItem[] {
  let seen = new Map<string, { store: Store; events: number; last?: string; runs: RunSummary[] }>();
  return () => {
    const next: typeof seen = new Map();
    const items: RunItem[] = [];
    for (const { cwd, name } of graphs()) {
      const key = `${cwd}\0${name ?? ""}`;
      try {
        const before = seen.get(key);
        const store = before?.store ?? new Store(cwd, name ?? null);
        const events = store.events();
        const last = events.at(-1)?.ts;
        const same = before && before.events === events.length && before.last === last;
        const runs = same ? before.runs : runsOf(events, name, before?.runs);
        next.set(key, { store, events: events.length, ...(last ? { last } : {}), runs });
        items.push(...runs.map((r) => ({ ...r, cwd })));
      } catch {
        // 이 그래프만 뺀다
      }
    }
    seen = next;
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RUNS_MAX);
  };
}

const graphs = (): { cwd: string; name?: string }[] => [
  ...recentProjects().flatMap(({ path: cwd }) => graphsOf(cwd).map((name) => ({ cwd, name }))),
  // 아직 계획이 없는 작업은 기록이 없어 빈 목록이 된다.
  ...listWorks(RUNS_MAX).filter((work) => !work.graph).map((work) => ({ cwd: placesOf(work)[0]!, name: workGraph(work.id) })),
];

function graphsOf(cwd: string): (string | undefined)[] {
  try {
    return [...(Store.has(cwd) ? [undefined] : []), ...Store.graphs(cwd)];
  } catch {
    return [];
  }
}
