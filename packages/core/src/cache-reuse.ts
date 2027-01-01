import { hashOutputs, keyMaterial, keyOf, type KeyMaterial } from "./hash.js";
import { handEdits, withEdits, type HandEdits } from "./hand-edits.js";
import { planOps, unappliedPlanHash } from "./planner.js";
import { resultProblem } from "./result-spec.js";
import { resolveNodeRunner, type ResolvedRunner } from "./runners.js";
import { depOutputs, type GraphState } from "./state.js";
import type { CacheEntry, Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";
import { isolationOf } from "./worktree.js";

/** 키가 같아도 현재 파일·그래프에서 이 결과를 쓸 수 없으면 그 이유를 돌려준다. edits: 결과를 낸 뒤 고친 산출물을 받아들였다. */
function cacheReuseIssue(root: string, graph: GraphSpec, id: string, entry: CacheEntry, edits: HandEdits | undefined): string | undefined {
  const node = graph.nodes[id]!;
  if (node.outputs && !edits && entry.outputs !== hashOutputs(root, node.outputs)) {
    return "its declared outputs were changed or removed since the cached run";
  }
  const unfit = resultProblem(node, entry.result);
  if (unfit) return `the cached run cannot be reused: ${unfit}`;
  if (node.planner && unappliedPlanHash(graph, id, entry.result)) return planOps(graph, id, entry.result).error;
}

export interface CacheLookup {
  key: string;
  material: KeyMaterial;
  forced: boolean;
  cacheable: boolean;
  /** 그대로 쓸 결과. 산출물을 고쳤으면(edits) 고친 내용을 넣은 결과다. */
  hit: CacheEntry | null;
  edits?: HandEdits;
  reuseIssue: string | undefined;
}

// A role-only host review can be claimed by another team's member after the cache lookup.
function isolatedReviewPossible(graph: GraphSpec, node: NodeSpec, runner: ResolvedRunner | null): boolean {
  const subject = node.reviewOf;
  if (subject === undefined) return false;
  if (node.team) return isolationOf(graph, node.team) === "worktree";
  if (graph.org?.isolation === "worktree") return true;
  return !runner && !!node.role && Object.keys(graph.teams ?? {}).some(team =>
    team !== graph.nodes[subject]?.team && isolationOf(graph, team) === "worktree");
}

function currentKey(store: Store, state: GraphState, id: string, runner: ResolvedRunner | null) {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const isolated = isolatedReviewPossible(graph, node, runner);
  const scope = node.reviewOf === undefined ? undefined : { isolated, outputs: graph.nodes[node.reviewOf]?.outputs };
  const material = keyMaterial(store.root, node, depOutputs(state, id), runner, id, scope, store.graph);
  return { isolated, material, key: keyOf(material) };
}

/**
 * 끝난 결과를 남겨 두었다가 다시 쓰는 노드인가.
 * run 노드는 inputs를 선언해야(빈 목록 포함) 캐시한다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으니 항상 실행한다.
 */
const keepsResult = (node: NodeSpec): boolean => node.agent !== undefined || node.inputs !== undefined;

/** 앞의 결과가 그대로여도 차례가 오면 언제나 다시 도는 노드인가. */
export const alwaysRuns = (graph: GraphSpec, id: string): boolean => {
  const node = graph.nodes[id]!;
  return !keepsResult(node) || isolatedReviewPossible(graph, node, resolveNodeRunner(graph, node));
};

/** 노드의 실행 캐시 적중 여부와 재사용 불가 이유를 계산한다 (엔진과 남은 일 판정이 같이 쓴다). */
export function cacheLookup(store: Store, state: GraphState, id: string, runner: ResolvedRunner | null): CacheLookup {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const { isolated, material, key } = currentKey(store, state, id, runner);
  const forced = state.nodes.get(id)?.force === true;
  const cacheable = material.reviewTarget !== null && keepsResult(node);
  const hit = cacheable && !forced ? store.cacheGet(key) : null;
  let reuseIssue: string | undefined;
  if (isolated) reuseIssue = "the reviewer may receive an isolated worktree with a different Git baseline";
  else if (material.reviewTarget === null) reuseIssue = "the Git review target could not be fingerprinted";
  const edits = hit && !reuseIssue ? handEdits(store, id, node, key, hit) : undefined;
  if (hit && !reuseIssue) reuseIssue = cacheReuseIssue(store.root, graph, id, hit, edits);
  if (reuseIssue || !hit) return { key, material, forced, cacheable, hit: null, reuseIssue };
  return { key, material, forced, cacheable, hit: withEdits(hit, edits), ...(edits ? { edits } : {}), reuseIssue };
}

// A review may be handed out long after the worker made it ready. Only publish its verdict
// under the original key if the same target still exists. An isolated reviewer sees a
// synthetic commit with a different HEAD and index, so cannot attest to the shared Git state.
export function reviewKeyMatches(store: Store, state: GraphState, id: string, key: string, isolated = false): boolean {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  if (node.reviewOf === undefined) return true;
  if (isolated) return false;
  const current = currentKey(store, state, id, resolveNodeRunner(graph, node));
  return current.material.reviewTarget != null && current.key === key;
}
