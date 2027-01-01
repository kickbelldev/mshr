import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalsFor } from "./approval-scope.js";
import { replaceFile } from "./atomic-file.js";
import { ancestors, descendants, nodeKind } from "./graph.js";
import { hashNow, inputPaths, keyMaterial, sha256, type FileHashes, type KeyMaterial } from "./hash.js";
import { differing } from "./input-watch.js";
import { changedFiles } from "./key-record.js";
import { atWork, beforeApproved, matcher } from "./later-edits.js";
import { reviewedContents } from "./outdated.js";
import { depOutputs, type Ask, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

/**
 * 승인 하나가 어느 파일의 어떤 내용까지인가.
 *
 * 승인하는 파일은 셋이다: 승인 노드가 적은 inputs, 위쪽 노드가 적은 파일(과 리뷰가 본 파일), 그리고 이 승인으로 하는 명령이 적은 inputs.
 * 물을 때 그 내용을 적어 두고(approved.json) 승인할 때, 그 명령을 시작하기 직전에, msh run을 다시 부를 때 견준다. 다르면 새로 묻는다.
 * 승인받은 뒤의 작업이 스스로 바꾼 것(버전 올리기, 빌드)은 승인한 일의 결과다: 그 작업이 끝날 때마다 적어 둔 내용을 맞춘다.
 */
interface ApprovedFiles {
  planId?: string;
  /** 어느 물음의 것인가. */
  ask: string;
  files: FileHashes;
}

/** 물음의 근거. key가 같으면 사용자가 본 것과 같다. files: 이 승인이 미치는 파일의 지금 내용. */
export interface ApprovalBasis {
  key: string;
  material: KeyMaterial;
  files: FileHashes;
}

export function approvalBasis(store: Store, state: GraphState, id: string): ApprovalBasis {
  const { root } = store;
  const graph = state.graph!;
  const before = [...ancestors(graph, id)].sort();
  const own = keyMaterial(root, graph.nodes[id]!, depOutputs(state, id), null, id);
  const known = new Map(own.inputs);
  const read = (paths: string[]) => paths.map((f): [string, string] => {
    if (!known.has(f)) known.set(f, hashNow(join(root, f)));
    return [f, known.get(f)!];
  });
  const listed = before.flatMap((dep) => {
    const { inputs = [], outputs = [], reviewOf } = graph.nodes[dep]!;
    const reviewed = reviewOf === undefined ? [] : reviewedContents(store, state, dep).map(([f]) => f);
    if (state.nodes.get(dep)?.status === "skipped" || inputs.length + outputs.length + reviewed.length === 0) return [];
    const globs = [...inputs, ...outputs];
    const files = [...new Set([...inputPaths(root, globs), ...reviewed])];
    read(files);
    return [{ dep, globs, files }];
  });
  // 사용자가 본 것은 승인받은 작업이 고치기 전의 내용이다. 그 작업이 고쳤다고 다시 묻지 않는다.
  const seen = beforeApproved(store, graph, id, [...known], [...(graph.nodes[id]!.inputs ?? []), ...listed.flatMap(({ globs }) => globs)], atWork(state));
  const removed = [...seen.keys()].filter((f) => !known.has(f));
  const upstreamFiles = listed.map(({ dep, globs, files }): [string, string] => {
    const gone = removed.length && globs.length ? removed.filter(matcher(globs)) : [];
    return [dep, sha256(JSON.stringify([...files, ...gone].filter((f) => seen.has(f)).sort().map((f) => [f, seen.get(f)])))];
  });
  const sorted = (files: Map<string, string>): FileHashes => [...files].sort(([a], [b]) => (a < b ? -1 : 1));
  const material: KeyMaterial = { ...own, inputs: sorted(seen), ...(upstreamFiles.length ? { upstreamFiles } : {}) };
  // 위쪽이 이전 입력으로 되돌아가 옛 캐시를 쓴 경우: 실행은 없었지만 사용자가 본 것과 다르다.
  const upstream = before.map((dep) => {
    const ns = state.nodes.get(dep);
    return [dep, ns?.status === "skipped" ? "skipped" : ns?.key, ns?.outputHash];
  });
  // 명령이 읽을 파일은 승인한 일을 하는 동안 바뀔 수 있어 key에는 넣지 않고 files로만 견준다.
  read(commandFiles(root, graph, id));
  return { key: sha256(JSON.stringify([material, upstream])), material, files: sorted(known) };
}

/** 이 승인으로 하는 명령: run 노드만 거쳐 닿는 것. 사이에 agent 노드가 있으면 그 작업이 만든 것을 읽으므로 넣지 않는다. */
function commandsUnder(graph: GraphSpec, id: string): string[] {
  const after = descendants(graph, [id]);
  return [...after].filter((x) => x !== id && nodeKind(graph.nodes[x]!) === "run" && [...ancestors(graph, x)].every((dep) => dep === id || !after.has(dep) || nodeKind(graph.nodes[dep]!) === "run"));
}

/** 그 명령들이 inputs에 적은 파일. 이 승인과 나란히 도는 작업이 만든다고 적은(outputs) 것은 그 작업의 결과로 따로 본다. */
function commandFiles(root: string, graph: GraphSpec, id: string): string[] {
  const inputs = commandsUnder(graph, id).map((x) => graph.nodes[x]!.inputs ?? []).filter((globs) => globs.length > 0);
  if (inputs.length === 0) return [];
  const [before, after] = [ancestors(graph, id), descendants(graph, [id])];
  const beside = new Set(Object.entries(graph.nodes).flatMap(([x, node]) => (node.outputs && !before.has(x) && !after.has(x) ? inputPaths(root, node.outputs) : [])));
  return [...new Set(inputs.flatMap((globs) => inputPaths(root, globs)))].filter((f) => !beside.has(f));
}

const path = (store: Store, id: string) => join(store.runDir(id), "approved.json");

function readApproved(store: Store, id: string): ApprovedFiles | undefined {
  try {
    return JSON.parse(readFileSync(path(store, id), "utf8")) as ApprovedFiles;
  } catch {
    return undefined;
  }
}

export function keepApproved(store: Store, state: GraphState, id: string, ask: string, files: FileHashes): void {
  replaceFile(path(store, id), JSON.stringify({ planId: state.planId, ask, files } satisfies ApprovedFiles) + "\n");
}

/**
 * 이 물음을 물은 뒤(승인했으면 승인받은 작업이 마지막으로 끝난 뒤) 바뀐 파일. 적어 두지 않던 버전의 물음이면 알 수 없어 빈 배열.
 * 승인받은 작업이 도는 동안에는 그 작업이 바꾸는 중일 수 있어 보지 않는다.
 */
export function changedSinceAsked(store: Store, state: GraphState, id: string, ask: Ask, files: FileHashes): string[] {
  if (ask.answer && [...descendants(state.graph!, [id])].some((x) => ["running", "claimed"].includes(state.nodes.get(x)?.status ?? ""))) return [];
  const kept = readApproved(store, id);
  return kept?.ask === ask.id ? changedFiles(kept.files, files) : [];
}

/** 이 계획에서 마지막으로 물은 뒤 바뀐 파일. 다시 묻는 까닭으로 보여 준다. */
export function changedSinceLastAsk(store: Store, state: GraphState, id: string, files: FileHashes): string[] {
  const kept = readApproved(store, id);
  return kept && kept.planId === state.planId ? differing(new Map(kept.files), new Map(files)).sort() : [];
}

/** 물음과 그 답이 지금도 그대로 유효한가. */
export function holds(store: Store, state: GraphState, id: string, ask: Ask, basis: ApprovalBasis): boolean {
  return ask.key === basis.key && changedSinceAsked(store, state, id, ask, basis.files).length === 0;
}

/** 승인받은 뒤의 작업이 끝났다: 그동안 바뀐 것은 그 작업이 한 일로 본다. 그래프 잠금 안에서 부른다. */
export function settleApproved(store: Store, state: GraphState, id: string): void {
  for (const approval of ancestors(state.graph!, id)) {
    const ask = state.asks.get(approval);
    if (!ask?.answer || readApproved(store, approval)?.ask !== ask.id) continue;
    keepApproved(store, state, approval, ask.id, approvalBasis(store, state, approval).files);
  }
}

/** 이 명령을 시작하려는 지금, 승인한 뒤 파일이 바뀌어 더는 기댈 수 없는 승인들. */
export function lapsedApprovals(store: Store, state: GraphState, id: string): string[] {
  const { direct, through } = approvalsFor(state, id);
  return [...direct, ...through].map(([approval]) => approval).filter((approval) => {
    const ask = state.asks.get(approval);
    return ask !== undefined && changedSinceAsked(store, state, approval, ask, approvalBasis(store, state, approval).files).length > 0;
  });
}
