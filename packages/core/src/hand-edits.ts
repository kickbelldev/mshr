import { outputsHash, sha256, type FileHashes } from "./hash.js";
import { remadeSince, withoutLater } from "./later-edits.js";
import { limitSummary } from "./summary-limit.js";
import type { CacheEntry, Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

/**
 * agent 노드가 낸 산출물(outputs)을 그 뒤에 사람이나 다른 작업이 고친 것.
 *
 * 명령은 같은 입력이면 같은 파일을 다시 만들지만 에이전트는 그렇지 않다. 다시 돌리면 고친 내용이 사라지고 되찾을 수 없다.
 * 명령이 만든 파일도 뒤의 에이전트가 고쳤으면 마찬가지다.
 * 그래서 고친 파일을 그 노드의 지금 결과로 받아들이고, 다른 이유로 다시 돌 때는 고친 파일을 에이전트에게 알린다.
 */
export interface HandEdits {
  /** 고친 파일. 파일 목록을 남기지 않던 예전 캐시의 결과면 비어 있다. */
  files: string[];
  /** 고친 파일까지 넣은 출력 해시. 같은 내용이면 같으므로 아래 노드는 고친 뒤 한 번만 다시 돈다. */
  outputHash: string;
  /** 지난 요약에 고친 파일을 알리는 말을 붙인 것. 아래 노드의 에이전트가 옛 요약만 믿지 않게 한다. */
  summary: string;
  /** 지금 산출물의 해시. */
  outputs: string;
}

/**
 * 지금 있는 산출물이 어느 결과에서 나왔나: 이 노드를 마지막으로 끝낸 실행의 키.
 * 그 뒤에 다시 시작한 적이 있으면(실패, 멈춤, 푼 배정) 반쯤 쓴 파일일 수 있어 undefined다.
 */
function madeBy(store: Store, id: string): string | undefined {
  const events = store.events();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if ((e.type === "start" || e.type === "claim") && e.id === id) return undefined;
    if (e.type === "finish" && e.id === id && e.status !== "skipped") return e.status === "failed" ? undefined : e.key;
  }
  return undefined;
}

function differing(made: [string, string][], now: [string, string][]): string[] {
  const before = new Map(made);
  return now.filter(([file, hash]) => before.get(file) !== hash).map(([file]) => file);
}

/** 캐시된 결과에 고친 산출물을 넣은, 지금 쓸 결과. */
export function withEdits(entry: CacheEntry, edits: HandEdits | undefined): CacheEntry {
  if (!edits) return entry;
  const { outputHash, summary, outputs } = edits;
  return { ...entry, outputHash, summary, outputs };
}

/**
 * 캐시된 결과 entry를 낸 뒤 고친 산출물. 고친 것이 없거나, 만든 파일이 없어졌거나, 이 결과의 파일인지 알 수 없으면 undefined.
 * now: 아래 노드가 고친 것을 뺀 지금 산출물. byAgents: 아래 agent 노드가 일하는 동안 바뀐 파일(later-edits.ts).
 * 명령이 만든 파일은 에이전트의 손을 거쳤을 때만 받아들인다: 그 뒤로는 명령으로 다시 만들 수 있는 파일이 아니다.
 */
export function handEdits(store: Store, id: string, node: NodeSpec, key: string, entry: CacheEntry, now: FileHashes, byAgents: ReadonlySet<string>): HandEdits | undefined {
  if (!node.outputs || !entry.outputs || (node.agent === undefined && byAgents.size === 0)) return undefined;
  const outputs = outputsHash(now);
  if (outputs === null || outputs === entry.outputs) return undefined;
  if (entry.files) {
    const left = new Set(now.map(([file]) => file));
    if (entry.files.some(([file]) => !left.has(file))) return undefined;
  }
  if (madeBy(store, id) !== key) return undefined;
  const files = entry.files ? differing(entry.files, now) : [];
  if (node.agent === undefined && files.some((file) => !byAgents.has(file))) return undefined;
  return {
    files,
    outputs,
    outputHash: sha256(`${entry.outputHash}\nedited ${outputs}`),
    summary: limitSummary(`${entry.summary}\nEdited after this step finished, so read the files as they are now: ${(files.length ? files : node.outputs).join(", ")}`),
  };
}

/**
 * 다시 돌릴 agent 노드에게 알릴, 지난번에 끝낸 뒤 고쳐진 산출물.
 * 끝낸 뒤에 이미 다시 시작한 적이 있으면 undefined: 무엇이 고친 것이고 무엇이 그 시도가 쓴 것인지 더는 가릴 수 없다.
 */
export function editedSince(store: Store, graph: GraphSpec, id: string): string[] | undefined {
  const node = graph.nodes[id]!;
  if (node.agent === undefined || !node.outputs) return [];
  const key = madeBy(store, id);
  if (key === undefined) return undefined;
  const made = store.cacheGet(key)?.files;
  if (!made) return [];
  const remade = remadeSince(store, graph, id);
  return differing(made, withoutLater(store, graph, id, node.outputs)).filter((file) => !remade(file));
}
