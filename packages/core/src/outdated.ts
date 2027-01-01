import { join } from "node:path";
import picomatch from "picomatch";
import { approvalsFor } from "./approval-scope.js";
import { ancestors, descendants, nodeKind } from "./graph.js";
import { hashNow, hashOutputs, inputPaths, type FileHashes } from "./hash.js";
import { differing } from "./input-watch.js";
import { readKeyRecord } from "./key-record.js";
import { changedPaths } from "./review-target.js";
import type { GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

/**
 * 끝난 확인(검사와 리뷰)이 지금 파일에도 맞는가.
 *
 * 통과했다는 기록은 그때 본 파일에 대한 것이다. 그 뒤에 파일이 바뀌면 기록은 그대로여도 지금 코드는 확인된 적이 없다.
 * 사용자에게 승인을 묻기 전에 이런 확인을 다시 하게 한다 (approval.ts). 무엇이 낡았는지는 여기서만 정한다.
 */
export interface Outdated {
  id: string;
  /** 본 뒤에 바뀐 파일. 도는 동안 바꿨다가 되돌린 것이면 비어 있다. */
  files: string[];
  /** 함께 다시 평가할 명령: 이 노드가 만든 파일이나 결과를 쓰는 것. */
  after: string[];
}

/** 끝난 결과가 있는가. 건너뛴 것과 실패한 것은 확인이 아니다. */
const passed = (state: GraphState, id: string) => ["succeeded", "cached"].includes(state.nodes.get(id)?.status ?? "");

/** 파일을 고치는 agent 작업인가. 리뷰와 질문은 읽기만 한다. */
const isWork = (node: NodeSpec) => node.agent !== undefined && node.reviewOf === undefined && node.askedBy === undefined;

/** 승인받아 하는 일(배포 등)인가. 확인이 아니므로 새 승인 없이 되풀이하지 않는다. */
function isApprovedWork(state: GraphState, id: string): boolean {
  const { direct, through } = approvalsFor(state, id);
  return direct.length + through.length > 0;
}

/** id와 그 뒤의 승인 사이에서 끝난 agent 작업들. */
export function workAfter(state: GraphState, id: string, before: ReadonlySet<string>): string[] {
  return [...descendants(state.graph!, [id])].filter((x) => x !== id && before.has(x) && isWork(state.graph!.nodes[x]!) && passed(state, x));
}

/** from에서 run 노드만 거쳐 닿는 run 노드들. */
function runsAfter(graph: GraphSpec, from: string): Set<string> {
  const found = new Set([from]);
  for (const at of found) for (const [id, node] of Object.entries(graph.nodes)) if (node.run !== undefined && node.needs?.includes(at)) found.add(id);
  found.delete(from);
  return found;
}

type Hash = (file: string) => string;

/**
 * 낡은 검사. 사이에서 에이전트가 일했으면 그 앞의 검사는 고치기 전의 상태를 본 것일 수 있다:
 * 바뀐 파일을 그 뒤의 다른 검사가 봤으면 그것으로 충분하고, 에이전트가 고쳐 쓴 산출물이나 이미 받아 쓴 결과는 다시 만들지 않는다.
 */
function outdatedCheck(store: Store, state: GraphState, id: string, before: ReadonlySet<string>, hash: Hash): Outdated | undefined {
  const graph = state.graph!;
  const node = graph.nodes[id]!;
  const key = state.nodes.get(id)!.key;
  const record = readKeyRecord(store, id);
  if (!node.inputs?.length || !key || record?.key !== key || isApprovedWork(state, id)) return undefined;
  // 도는 동안 입력이 바뀐 성공은 캐시되지 않는다 (input-watch.ts).
  const kept = store.cacheGet(key);
  let files = differing(new Map(record.material.inputs), new Map(inputPaths(store.root, node.inputs).map((f) => [f, hash(f)])));
  if (files.length === 0 && kept) return undefined;
  const work = workAfter(state, id, before);
  if (work.length > 0) {
    if (node.result !== undefined || (node.outputs && kept?.outputs !== hashOutputs(store.root, node.outputs))) return undefined;
    const later = [...descendants(graph, work)].filter((x) => before.has(x) && graph.nodes[x]!.run !== undefined && passed(state, x));
    const seen = new Set(later.flatMap((x) => [...(readKeyRecord(store, x)?.material.inputs.map(([f]) => f) ?? []), ...inputPaths(store.root, graph.nodes[x]!.inputs ?? [])]));
    files = files.filter((f) => !seen.has(f));
    if (files.length === 0) return undefined;
  }
  // 통과했는지만 보는 검사라면 그 뒤의 명령까지 되풀이할 까닭이 없다.
  const makes = node.outputs !== undefined || node.result !== undefined;
  return { id, files, after: makes ? [...runsAfter(graph, id)].filter((x) => before.has(x) && !isApprovedWork(state, x)) : [] };
}

/** 낡은 리뷰. 리뷰한 뒤에 에이전트가 일했으면 지적을 받아 고친 것이라 다시 맡기지 않는다. */
function outdatedReview(store: Store, state: GraphState, id: string, before: ReadonlySet<string>): Outdated | undefined {
  const reviewed = reviewedFiles(store, state, id);
  if (!reviewed || workAfter(state, id, before).length > 0) return undefined;
  const files = differing(new Map(reviewed), new Map(reviewedNow(store.root, state.graph!, id, reviewed)));
  return files.length > 0 ? { id, files, after: [] } : undefined;
}

/** gate가 기다린 확인 가운데 본 뒤에 파일이 바뀐 것. */
export function outdatedBefore(store: Store, state: GraphState, gate: string): Outdated[] {
  const graph = state.graph!;
  const before = ancestors(graph, gate);
  const known = new Map<string, string>();
  const hash: Hash = (file) => {
    if (!known.has(file)) known.set(file, hashNow(join(store.root, file)));
    return known.get(file)!;
  };
  return [...before].sort().flatMap((id) => {
    if (!passed(state, id)) return [];
    const node = graph.nodes[id]!;
    const found = nodeKind(node) === "run" ? outdatedCheck(store, state, id, before, hash) : node.reviewOf !== undefined ? outdatedReview(store, state, id, before) : undefined;
    return found ? [found] : [];
  });
}

/** 지난번에 내놓을 때 적어 둔, 그 리뷰가 볼 파일. 기록이 없으면 undefined. */
function reviewedFiles(store: Store, state: GraphState, id: string): FileHashes | undefined {
  const record = readKeyRecord(store, id);
  return record && record.key === state.nodes.get(id)?.key ? record.reviewed : undefined;
}

const contents = (root: string, files: string[]): FileHashes => files.map((f) => [f, hashNow(join(root, f))]);

function reviewedNow(root: string, graph: GraphSpec, id: string, reviewed: FileHashes): FileHashes {
  const outputs = graph.nodes[graph.nodes[id]!.reviewOf!]?.outputs;
  return contents(root, outputs ? inputPaths(root, outputs) : reviewed.map(([f]) => f));
}

/** 끝난 리뷰가 본 파일의 지금 내용. 무엇을 봤는지 모르면 빈 배열. */
export function reviewedContents(store: Store, state: GraphState, id: string): FileHashes {
  const reviewed = reviewedFiles(store, state, id);
  return reviewed ? reviewedNow(store.root, state.graph!, id, reviewed) : [];
}

/**
 * 리뷰를 내놓을 때 적어 둘, 리뷰할 파일: 리뷰받는 노드가 outputs를 적었으면 그 파일,
 * 아니면 커밋하지 않은 파일과 그 작업이 시작된 뒤 커밋한 파일. 다른 팀이 맡은(owns) 파일은 그 팀의 리뷰가 본다.
 * 내용만 견주므로 커밋이나 스테이징만 한 것은 바뀐 것이 아니고, 관계없는 파일이 새로 생겨도 그렇다.
 */
export function filesToReview(root: string, state: GraphState, id: string): FileHashes | undefined {
  const graph = state.graph!;
  const subject = graph.nodes[id]!.reviewOf;
  const work = subject === undefined ? undefined : graph.nodes[subject];
  if (!work) return undefined;
  if (work.outputs) return contents(root, inputPaths(root, work.outputs));
  const ns = state.nodes.get(subject!);
  const others = Object.entries(graph.teams ?? {}).flatMap(([name, team]) => (name !== work.team && team.owns?.length ? [picomatch(team.owns, { dot: true })] : []));
  const files = changedPaths(root, ns?.claimedAt ?? ns?.startedAt);
  return files && contents(root, files.filter((f) => !others.some((owns) => owns(f))));
}
