import { hashOutputs } from "./hash.js";
import { planOps, unappliedPlanHash } from "./reshape.js";
import { resultSpec } from "./result-spec.js";
import type { CacheEntry } from "./store.js";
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
