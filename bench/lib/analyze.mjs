/**
 * mshr로 맡긴 실행의 시간이 어디로 갔나. 그래프의 상태와 구간은 core가 정한 것(buildMapData)만 쓰고 여기서 다시 해석하지 않는다.
 * 시간은 모두 초.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildMapData, pastMap, runsOf } from "../../packages/core/dist/index.js";

const WORK = new Set(["run", "work"]);

/** 일한 폴더에 남은 그래프의 기록들. 이름 있는 그래프를 썼을 수도 있다. */
export function journals(dir) {
  const root = join(dir, ".mshr");
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true }).filter((f) => /(^|\/)events\.jsonl$/.test(f)).sort()
    .map((f) => readFileSync(join(root, f), "utf8").split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

/** 한 기록에 든 계획마다의 지도. 지난 계획도 그때 한 일이 있으면 센다. end: 에이전트가 끝난 시각(ms). */
const mapsOf = (events, end) => runsOf(events).map(({ planId, past }) => (past ? pastMap(events, undefined, planId) : buildMapData(events, undefined, end)));

/** 겹친 구간을 합친 길이와, 비어 있던 사이들. */
function union(list) {
  const merged = [];
  for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}
const total = (list) => list.reduce((n, [a, b]) => n + b - a, 0);
/** list에서 minus에 든 시간을 뺀다. 둘 다 union의 결과. */
function without(list, minus) {
  return list.flatMap(([a, b]) => {
    const out = [];
    let at = a;
    for (const [c, d] of minus) {
      if (d <= at || c >= b) continue;
      if (c > at) out.push([at, c]);
      at = Math.max(at, d);
    }
    return at < b ? [...out, [at, b]] : out;
  });
}

/** 가장 긴 사슬: 자리가 끝없이 많고 기다림이 없어도 이보다 빨리 끝날 수 없다. */
function longestChain(nodes, took) {
  const seen = new Map();
  const at = (id) => {
    if (!seen.has(id)) {
      seen.set(id, 0);
      const node = nodes.get(id);
      seen.set(id, node ? took.get(id) + Math.max(0, ...node.needs.map(at)) : 0);
    }
    return seen.get(id);
  };
  return Math.max(0, ...[...nodes.keys()].map(at));
}

/** start, end: 에이전트가 시작하고 끝난 시각(ms). 그래프를 쓰지 않았으면 undefined. */
export function analyze(graphs, start, end) {
  const maps = graphs.flatMap((events) => mapsOf(events, end));
  if (!maps.length) return undefined;
  const wall = (end - start) / 1000;
  // 먼저 있던 그래프를 이어 쓰면 기록에 지난 일도 있다. 이번에 시작한 것만 본다.
  const spans = maps.flatMap((map) => {
    const zero = (Date.parse(map.startedAt) - start) / 1000;
    return map.nodes.flatMap((node) => node.segments.filter((s) => zero + s.start >= 0).map((s, i, now) => ({ id: node.id, kind: node.kind, as: s.kind, status: s.status, nth: now.slice(0, i).filter((x) => WORK.has(x.kind)).length, from: zero + s.start, to: zero + (s.end ?? map.duration), usd: s.costUsd ?? 0 })));
  });
  const work = spans.filter((s) => WORK.has(s.as));
  const round = (n) => Math.round(n * 10) / 10;
  const base = { plans: maps.length, nodes: maps.at(-1).nodes.filter((n) => n.status !== "removed").length, state: maps.at(-1).state };
  if (!work.length) return { ...base, worked: false };

  const busy = union(work.map((s) => [s.from, s.to]));
  const [first, last] = [busy[0][0], busy.at(-1)[1]];
  const idle = without([[first, last]], busy);
  const waits = union(spans.filter((s) => s.as === "wait").map((s) => [s.from, s.to]));
  const pickup = without(idle, without(idle, waits));
  // 앞선 실패가 아직 다시 통과하지 않았는데 아무것도 돌지 않던 시간.
  const broken = union(work.filter((s) => s.status === "failed").map((s) => [s.to, Math.min(last, ...work.filter((x) => x.id === s.id && x.from >= s.to).map((x) => x.from))]));
  const rest = without(idle, pickup);
  const stalled = without(rest, without(rest, broken));

  const agents = work.filter((s) => s.kind === "agent");
  const again = agents.filter((s) => s.nth > 0);
  // 다시 한 일 가운데, 그 사이 어떤 것도 실패하지 않은 것: 리드가 생각을 바꿨거나 앞 작업의 결과가 달라졌다.
  const unprompted = again.filter((s) => {
    const before = agents.filter((x) => x.id === s.id && x.to <= s.from).at(-1);
    return before?.status === "succeeded" && !work.some((x) => x.status === "failed" && x.to >= before.to && x.to <= s.from);
  });
  const sum = (list) => list.reduce((n, s) => n + s.to - s.from, 0);
  const nodes = new Map(maps.at(-1).nodes.filter((n) => n.status !== "removed").map((n) => [n.id, n]));
  const took = new Map([...nodes.keys()].map((id) => [id, sum(work.filter((s) => s.id === id))]));
  return {
    ...base,
    worked: true,
    agentNodes: [...nodes.values()].filter((n) => n.kind === "agent").length,
    /** 처음 일이 시작되기까지: 읽고, 그래프를 짜고, 첫 서브에이전트를 띄운다. */
    planning: round(first),
    /** 하나라도 일하던 시간과, 그동안 평균 몇 개가 함께 돌았나. */
    working: round(total(busy)),
    together: round(sum(work) / total(busy) || 0),
    /** 아무것도 돌지 않는데 맡을 수 있는 작업이 리드를 기다렸다. */
    waitingForLead: round(total(pickup)),
    /** 아무것도 돌지 않고, 실패한 검사를 누가 돌려보내기를 기다렸다. */
    waitingAfterFailure: round(total(stalled)),
    between: round(total(rest) - total(stalled)),
    /** 마지막 일이 끝난 뒤 리드가 마무리한 시간. */
    wrapUp: round(wall - last),
    longestChain: round(longestChain(nodes, took)),
    /** 이번에 다시 하지 않고 전의 결과를 그대로 쓴 작업. */
    reused: [...nodes.values()].filter((n) => (n.status === "succeeded" || n.status === "cached") && !work.some((s) => s.id === n.id)).length,
    agentRuns: agents.length,
    agentSeconds: round(sum(agents)),
    failedChecks: work.filter((s) => s.kind === "run" && s.status === "failed").length,
    reruns: again.length,
    rerunSeconds: round(sum(again)),
    unpromptedReruns: unprompted.length,
    unpromptedSeconds: round(sum(unprompted)),
    /** msh가 직접 띄운 에이전트의 비용. 리드의 서브에이전트가 쓴 것은 리드의 합계에 들어 있다. */
    headlessUsd: agents.reduce((n, s) => n + s.usd, 0),
  };
}
