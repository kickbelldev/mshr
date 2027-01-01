import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalsFor } from "./approval-scope.js";
import { replaceFile } from "./atomic-file.js";
import type { GivenAnswer } from "./events.js";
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
 * 승인받은 뒤의 작업이 스스로 바꾼 것(버전 올리기, 빌드)은 승인한 일의 결과다: 그 작업이 끝날 때마다 적어 둔 내용을 맞춘다 (settleApproved).
 */
interface ApprovedFiles {
  planId?: string;
  /** 어느 물음의 것인가. */
  ask: string;
  files: FileHashes;
  /** 승인받은 작업(by)이 도는 동안 바뀌었지만 그 작업이 바꿨다고 할 수 없는 파일과, 그 작업이 끝났을 때의 내용(없어졌으면 null). */
  unclear?: [file: string, left: string | null, by: string][];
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

const write = (store: Store, id: string, kept: ApprovedFiles) => replaceFile(path(store, id), JSON.stringify(kept) + "\n");

export function keepApproved(store: Store, state: GraphState, id: string, ask: string, files: FileHashes): void {
  write(store, id, { planId: state.planId, ask, files });
}

const working = (state: GraphState, id: string) => ["running", "claimed"].includes(state.nodes.get(id)?.status ?? "");

const contentOf = (files: ReadonlyMap<string, string>, f: string): string | null => files.get(f) ?? null;

/** 승인받은 작업이 도는 동안 바뀐 그대로인가. */
const asLeft = ({ unclear = [] }: ApprovedFiles, files: ReadonlyMap<string, string>) => {
  const left = new Map(unclear.map(([f, h]) => [f, h]));
  return (f: string) => left.has(f) && left.get(f) === contentOf(files, f);
};

/**
 * 이 물음을 물은 뒤 바뀐 파일. 적어 두지 않던 버전의 물음이면 알 수 없어 빈 배열.
 * 승인했으면, 승인받은 작업이 도는 동안 바뀐 것은 세지 않는다: 그 작업이 바꿨을 수 있고, 남은 명령이 없으면 물을 것도 없다.
 * 남은 명령이 있으면 시작하기 직전에 본다 (lapsedApprovals).
 */
export function changedSinceAsked(store: Store, state: GraphState, id: string, ask: Ask, files: FileHashes): string[] {
  const kept = readApproved(store, id);
  if (kept?.ask !== ask.id) return [];
  if (!ask.answer) return changedFiles(kept.files, files);
  if ([...descendants(state.graph!, [id])].some((x) => working(state, x))) return [];
  const live = new Map(files);
  const left = asLeft(kept, live);
  const changed = new Set(differing(new Map(kept.files), live).filter((f) => !left(f)));
  return changedFiles(kept.files.filter(([f]) => changed.has(f)), files.filter(([f]) => changed.has(f)));
}

/**
 * 이 계획에서 마지막으로 물은 뒤 달라진 것. 다시 묻는 까닭으로 보여 준다.
 * 바뀐 파일이 모두 승인받은 작업이 도는 동안 바뀐 것이면 그 작업이 한 일일 수 있다. 그때 승인하면 앞의 승인을 이어 간다(continues):
 * 버전 올리기처럼 이미 끝낸 명령을 되풀이하면 안 된다.
 */
export function newsSinceLastAsk(store: Store, state: GraphState, id: string, files: FileHashes): { changed: string[]; during?: string[]; continues?: GivenAnswer } {
  const kept = readApproved(store, id);
  if (!kept || kept.planId !== state.planId) return { changed: [] };
  const live = new Map(files);
  const changed = differing(new Map(kept.files), live).sort();
  const given = givenAnswer(store, state, id, kept.ask);
  const left = asLeft(kept, live);
  // 답하기 전에 위쪽만 다시 돈 물음은 바뀐 것이 없어야 이어 간다.
  if (!given || !changed.every(left) || (given.answered && changed.length === 0)) return { changed };
  const during = [...new Set((kept.unclear ?? []).flatMap(([f, , by]) => (changed.includes(f) ? [by] : [])))].sort();
  return { changed, ...(during.length ? { during } : {}), continues: given.answer };
}

/** 이 물음에 승인한 답, 아직 답하지 않았으면 이 물음이 이어 가려던 답. 그 뒤에 이 승인이나 앞의 일을 다시 시켰으면(rerun) 없다. */
function givenAnswer(store: Store, state: GraphState, id: string, ask: string): { answer: GivenAnswer; answered: boolean } | undefined {
  const before = ancestors(state.graph!, id);
  const events = store.events();
  let open: GivenAnswer | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "patch" && e.force?.some((x) => x === id || before.has(x))) return undefined;
    if (e.type === "finish" && e.ask === ask) return e.status === "succeeded" ? { answer: { outputHash: e.outputHash!, ...(e.result !== undefined ? { result: e.result } : {}) }, answered: true } : undefined;
    if (e.type === "ready" && e.ask === ask) open = e.continues;
    else if (open || e.type === "plan") break;
  }
  return open && { answer: open, answered: false };
}

/** 물음과 그 답이 지금도 그대로 유효한가. */
export function holds(store: Store, state: GraphState, id: string, ask: Ask, basis: ApprovalBasis): boolean {
  return ask.key === basis.key && changedSinceAsked(store, state, id, ask, basis.files).length === 0;
}

/**
 * 승인받은 뒤의 작업이 끝났다: 그동안 바뀐 파일을 누가 바꿨는지 가른다. 그래프 잠금 안에서 부른다.
 *
 * 파일만 보고는 그 작업이 바꿨는지 그사이 밖에서 바꿨는지 알 수 없어, 그래프에 적은 것으로 정한다 (later-edits.ts와 같은 규칙).
 * - outputs에 적은 파일은 그 작업이 한 일이다: 지금 내용을 승인받은 것으로 적는다.
 * - outputs를 적지 않은 agent 작업은 파일을 고치라고 승인받은 일이라, 바뀐 것을 모두 그 작업이 한 일로 본다. known: worktree에서 일해 바꾼 파일을 정확히 알면 그 목록.
 * - 그 밖의 것은 알 수 없다(unclear): 다음 명령이 그 파일로 나아가기 전에 묻는다. outputs를 적은 명령이 적지 않은 파일이면 밖에서 바뀐 것이다.
 */
export function settleApproved(store: Store, state: GraphState, id: string, known?: string[]): void {
  const node = state.graph!.nodes[id]!;
  const declared = node.outputs && matcher(node.outputs);
  const own = (f: string) => declared?.(f) || (node.agent !== undefined && (known ? known.includes(f) : !declared));
  for (const approval of ancestors(state.graph!, id)) {
    const ask = state.asks.get(approval);
    const kept = readApproved(store, approval);
    if (!ask?.answer || kept?.ask !== ask.id) continue;
    const live = new Map(approvalBasis(store, state, approval).files);
    const files = new Map(kept.files);
    const left = asLeft(kept, live);
    const changed = differing(files, live);
    const unclear = (kept.unclear ?? []).filter(([f]) => changed.includes(f) && left(f) && !own(f));
    for (const f of changed) {
      if (own(f)) {
        if (live.has(f)) files.set(f, live.get(f)!);
        else files.delete(f);
      } else if (!left(f) && !(node.run !== undefined && declared)) unclear.push([f, contentOf(live, f), id]);
    }
    write(store, approval, { ...kept, files: [...files], unclear });
  }
}

/**
 * 이 명령을 시작하려는 지금, 승인한 뒤 파일이 바뀌어 더는 기댈 수 없는 승인들(lapsed).
 * 승인받은 다른 작업이 아직 돌고 있으면 그 작업이 바꾸는 중일 수 있어, 끝날 때까지 정하지 않는다(unsettled). 그 작업의 outputs면 기다리지 않는다.
 */
export function lapsedApprovals(store: Store, state: GraphState, id: string): { lapsed: string[]; unsettled: boolean } {
  const graph = state.graph!;
  const { direct, through } = approvalsFor(state, id);
  let unsettled = false;
  const lapsed = [...direct, ...through].map(([approval]) => approval).filter((approval) => {
    const kept = readApproved(store, approval);
    if (!kept || kept.ask !== state.asks.get(approval)?.id) return false;
    const busy = [...descendants(graph, [approval])].filter((x) => working(state, x));
    const making = busy.flatMap((x) => (graph.nodes[x]!.outputs ? [matcher(graph.nodes[x]!.outputs!)] : []));
    const changed = differing(new Map(kept.files), new Map(approvalBasis(store, state, approval).files)).filter((f) => !making.some((makes) => makes(f)));
    if (changed.length > 0 && busy.length > 0) unsettled = true;
    return changed.length > 0;
  });
  return { lapsed, unsettled };
}
