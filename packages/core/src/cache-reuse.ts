import { hashOutputs, keyMaterial, keyOf, type KeyMaterial } from "./hash.js";
import { planOps, unappliedPlanHash } from "./reshape.js";
import { resultSpec } from "./result-spec.js";
import type { ResolvedRunner } from "./runners.js";
import { depOutputs, type GraphState } from "./state.js";
import type { CacheEntry, Store } from "./store.js";
import type { GraphSpec } from "./types.js";

/** 키가 같아도 현재 파일·그래프에서 이 결과를 쓸 수 없으면 그 이유를 돌려준다. */
export function cacheReuseIssue(root: string, graph: GraphSpec, id: string, entry: CacheEntry): string | undefined {
  const node = graph.nodes[id]!;
  if (node.outputs && entry.outputs !== hashOutputs(root, node.outputs)) {
    return "its declared outputs were changed or removed since the cached run";
  }
  if (resultSpec(node) && entry.result === undefined) return "the cached run has no required JSON result";
  if (node.planner && unappliedPlanHash(graph, id, entry.result)) return planOps(graph, id, entry.result).error;
}

export interface CacheLookup {
  key: string;
  material: KeyMaterial;
  forced: boolean;
  cacheable: boolean;
  hit: CacheEntry | null;
  reuseIssue: string | undefined;
}

/** 노드의 실행 캐시 적중 여부와 재사용 불가 이유를 계산한다 (엔진과 남은 일 판정이 같이 쓴다). */
export function cacheLookup(store: Store, state: GraphState, id: string, runner: ResolvedRunner | null): CacheLookup {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const material = keyMaterial(store.root, node, depOutputs(state, id), runner, id);
  const key = keyOf(material);
  // run 노드는 inputs를 선언해야(빈 목록 포함) 캐시한다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으니 항상 실행한다.
  const forced = state.nodes.get(id)?.force === true;
  const cacheable = node.agent !== undefined || node.inputs !== undefined;
  let hit = cacheable && !forced ? store.cacheGet(key) : null;
  const reuseIssue = hit ? cacheReuseIssue(store.root, graph, id, hit) : undefined;
  if (reuseIssue) hit = null;
  return { key, material, forced, cacheable, hit, reuseIssue };
}
