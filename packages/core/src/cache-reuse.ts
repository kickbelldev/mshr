import { approvalsFor } from "./approval-scope.js";
import { hashOutputs, keyMaterial, keyOf, type KeyMaterial } from "./hash.js";
import { handEdits, withEdits, type HandEdits } from "./hand-edits.js";
import { overAge } from "./max-age.js";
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
  /** inputs가 없는데도 결과를 다시 쓰는 것은 승인받은 일이기 때문이다. */
  approved: boolean;
  /** 그대로 쓸 결과. 산출물을 고쳤으면(edits) 고친 내용을 넣은 결과다. */
  hit: CacheEntry | null;
  edits?: HandEdits;
  reuseIssue: string | undefined;
  /** maxAge를 넘겼지만 아직 끝나지 않은 실행이 쓰던 것이라 그대로 쓰면, 얼마나 오래됐는지. */
  aged?: string;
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
  const base = keyMaterial(store.root, node, depOutputs(state, id), runner, id, scope, store.graph);
  // inputs를 선언한 노드는 선언한 것만 본다.
  const given = node.inputs === undefined ? approvalsFor(state, id) : { direct: [], through: [] };
  const material: KeyMaterial = given.through.length > 0 ? { ...base, approvals: given.through } : base;
  return { isolated, material, key: keyOf(material), approved: given.direct.length + given.through.length > 0 };
}

/**
 * 끝난 결과를 남겨 두었다가 다시 쓰는 노드인가.
 * run 노드는 inputs를 선언해야(빈 목록 포함) 캐시한다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으니 항상 실행한다.
 * 승인받은 일(배포, 머지)은 다르다: 승인 한 번은 성공 한 번까지만 허락한 것이라, 그 승인이 그대로면 다시 실행하지 않는다.
 */
const keepsResult = (node: NodeSpec, approved: boolean): boolean => node.agent !== undefined || node.inputs !== undefined || approved;

/** reset의 노드들을 다시 평가할 때, 앞의 결과가 그대로여도 다시 도는 노드인가. 다시 물을 승인으로 하던 일은 새 승인으로 다시 한다. */
export function alwaysRuns(state: GraphState, id: string, reset: ReadonlySet<string>): boolean {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const { direct, through } = approvalsFor(state, id);
  const approvals = [...direct, ...through];
  const approved = approvals.length > 0 && !approvals.some(([approval]) => reset.has(approval));
  return !keepsResult(node, approved) || isolatedReviewPossible(graph, node, resolveNodeRunner(graph, node));
}

/** 노드의 실행 캐시 적중 여부와 재사용 불가 이유를 계산한다 (엔진과 남은 일 판정이 같이 쓴다). */
export function cacheLookup(store: Store, state: GraphState, id: string, runner: ResolvedRunner | null): CacheLookup {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const { isolated, material, key, approved } = currentKey(store, state, id, runner);
  const forced = state.nodes.get(id)?.force === true;
  const cacheable = material.reviewTarget !== null && keepsResult(node, approved);
  const hit = cacheable && !forced ? store.cacheGet(key) : null;
  let reuseIssue: string | undefined;
  if (isolated) reuseIssue = "the reviewer may receive an isolated worktree with a different Git baseline";
  else if (material.reviewTarget === null) reuseIssue = "the Git review target could not be fingerprinted";
  const aged = hit ? overAge(node, hit.made) : undefined;
  if (aged && !state.inUse.has(key)) reuseIssue ??= aged;
  const edits = hit && !reuseIssue ? handEdits(store, id, node, key, hit) : undefined;
  if (hit && !reuseIssue) reuseIssue = cacheReuseIssue(store.root, graph, id, hit, edits);
  if (reuseIssue || !hit) return { key, material, forced, cacheable, approved, hit: null, reuseIssue };
  return { key, material, forced, cacheable, approved, hit: withEdits(hit, edits), ...(edits ? { edits } : {}), ...(aged ? { aged } : {}), reuseIssue };
}

/** 승인받은 명령이면 지금 파일로 만든 캐시 키. 아니면 undefined. */
export function approvedKey(store: Store, state: GraphState, id: string): string | undefined {
  const { direct, through } = approvalsFor(state, id);
  return state.graph!.nodes[id]!.run !== undefined && direct.length + through.length > 0 ? currentKey(store, state, id, null).key : undefined;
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
