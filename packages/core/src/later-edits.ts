import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import type { FileEdit, TimedEvent } from "./events.js";
import { ancestors, descendants } from "./graph.js";
import { hashInputs, hashNow, inputPaths, type FileHashes } from "./hash.js";
import type { GraphState } from "./state.js";
import type { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";
import { isolationOf } from "./worktree.js";

/**
 * 앞 노드의 파일을 뒤 노드가 고치는 그래프 (초안 쓰기 → 다듬기, 코드 생성 → 손보기).
 *
 * 뒤 노드가 그래프대로 고친 것은 앞 노드에게 바뀐 것이 아니다. 그렇게 보면 앞 노드의 결과가 달라져 고치는 일을 msh run마다
 * 새로 하거나, 앞의 명령이 파일을 다시 만들어 고친 내용을 지운다. 그래서 노드가 끝날 때 앞 노드의 파일을 어떻게 바꿨는지
 * 기록(finish의 rewrote)에 남기고, 앞 노드의 파일을 견줄 때는 그 변경을 되돌려 본다(withoutLater).
 * 사람이 고친 것은 기록에 없으므로 전처럼 바뀐 것으로 보인다 (hand-edits.ts).
 */

/** 시작할 때 적어 두는, 이 노드가 고칠 수 있는 앞 노드의 파일. */
interface Before {
  /** 앞 노드의 outputs. */
  of: string[];
  /** 명령: 적은 outputs 가운데 앞 노드의 것만 본다. 명령이 적지 않고 바꾼 것은 사람이 고친 것과 가릴 수 없다. */
  within?: string[];
  /** agent 노드가 inputs와 outputs 양쪽에 적은 파일. 만든 앞 노드가 없어도 스스로 고쳤는지 봐야 한다. */
  both?: [inputs: string[], outputs: string[]];
  files: FileHashes;
}

const beforePath = (store: Store, id: string) => join(store.dir, "runs", id, "before.json");

const common = (root: string, a: string[], b: string[]) => {
  const files = new Set(inputPaths(root, b));
  return inputPaths(root, a).filter((f) => files.has(f));
};

function filesIn(root: string, { of, within, both }: Omit<Before, "files">): FileHashes {
  const files = new Set([...(within ? common(root, of, within) : inputPaths(root, of)), ...(both ? common(root, ...both) : [])]);
  return [...files].map((f) => [f, hashNow(join(root, f))]);
}

/** 이 노드가 바꾸는지 볼 파일의 자리. outputs를 적지 않은 명령과 리뷰는 파일을 고치는 일로 보지 않는다. */
function scopeOf(graph: GraphSpec, id: string): Omit<Before, "files"> | undefined {
  const node = graph.nodes[id]!;
  const agent = node.agent !== undefined && node.reviewOf === undefined && node.askedBy === undefined;
  if (!node.outputs && !agent) return undefined;
  const of = [...new Set([...ancestors(graph, id)].flatMap((dep) => graph.nodes[dep]!.outputs ?? []))];
  const both = agent && node.outputs && node.inputs?.length ? ([node.inputs, node.outputs] as [string[], string[]]) : undefined;
  if (of.length === 0 && !both) return undefined;
  return { of, ...(agent ? {} : { within: node.outputs! }), ...(both ? { both } : {}) };
}

/** 노드를 시작하거나 맡기기 직전에 부른다. */
export function noteBefore(store: Store, graph: GraphSpec, id: string): void {
  const scope = scopeOf(graph, id);
  if (!scope) return rmSync(beforePath(store, id), { force: true });
  store.runDir(id);
  writeFileSync(beforePath(store, id), JSON.stringify({ ...scope, files: filesIn(store.root, scope) } satisfies Before));
}

/**
 * 노드가 끝날 때 finish에 적을, 시작한 뒤 바꾼 앞 노드의 파일. 실패했어도 적는다.
 * known: 이 노드가 바꾼 파일을 정확히 알면(worktree에서 일했으면) 그 목록. 본 트리에 반영하지 않았으면 빈 배열.
 */
export function rewroteField(store: Store, id: string, known?: string[]): { rewrote?: FileEdit[] } {
  let before: Before;
  try {
    before = JSON.parse(readFileSync(beforePath(store, id), "utf8")) as Before;
  } catch {
    return {};
  }
  const was = new Map(before.files);
  const now = new Map(filesIn(store.root, before));
  const rewrote = [...new Set([...was.keys(), ...now.keys()])]
    .filter((f) => was.get(f) !== now.get(f) && (!known || known.includes(f)))
    .sort()
    .map((f): FileEdit => [f, was.get(f) ?? null, now.get(f) ?? null]);
  return rewrote.length ? { rewrote } : {};
}

/** 지워져서 glob으로 찾을 수 없는 파일이 그 자리의 것이었나. tinyglobby처럼 폴더 이름은 그 안의 파일까지 본다. */
export function matcher(patterns: string[]): (file: string) => boolean {
  const wide = (list: string[]) => list.flatMap((p) => [p, `${p.replace(/\/$/, "")}/**`]);
  const not = patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
  return picomatch(wide(patterns.filter((p) => !p.startsWith("!"))), not.length ? { ignore: wide(not) } : {});
}

const began = (e: TimedEvent): e is TimedEvent & { type: "start" | "claim" } => e.type === "start" || e.type === "claim";

/** 조건에 맞는 마지막 기록의 위치. 없으면 -1. */
function lastIndex(events: TimedEvent[], fits: (e: TimedEvent) => boolean): number {
  for (let i = events.length - 1; i >= 0; i--) if (fits(events[i]!)) return i;
  return -1;
}

/** 이 노드의 마지막 실행이 성공으로 끝나 그대로 서 있는가. */
export function lastSucceeded(events: TimedEvent[], id: string): boolean {
  const last = events[lastIndex(events, (e) => (began(e) || e.type === "finish") && e.id === id)];
  return last?.type === "finish" && (last.status === "succeeded" || last.status === "cached");
}

/** 지금 본 트리에서 일하고 있는 노드. 자기 worktree에서 일하면 그동안 본 트리의 파일을 바꾸지 않는다. */
export function atWork(state: GraphState): string[] {
  const graph = state.graph!;
  return [...state.nodes].flatMap(([id, ns]) => {
    if (ns.status === "claimed") return ns.claimWorkspace ? [] : [id];
    const node = graph.nodes[id];
    const apart = node?.agent !== undefined && (node.team ? isolationOf(graph, node.team) : graph.org?.isolation) === "worktree";
    return ns.status === "running" && !apart ? [id] : [];
  });
}

interface View {
  /** agent 노드의 inputs를 견준다: 스스로 바꾼 것도 되돌린다. */
  inputs?: boolean;
  /** 지금 일하고 있는 노드(atWork). 아직 끝나지 않았어도 지금까지 바꾼 것은 그 노드가 한 일이다. */
  working?: string[];
  /** 이 노드가 고친 것만 되돌린다. */
  counts?: (by: string) => boolean;
  /**
   * 이 노드가 outputs에 적은 파일이면, 고친 뒤에 또 바뀌었어도 되돌린다: 마지막으로 만든 쪽이 그 노드라, 그 뒤의 수정은 그 노드의 결과를 고친 것이다.
   * 그 수정을 자기 결과로 받아들일 agent 노드에만 쓴다.
   */
  answersFor?: (by: string) => boolean;
}

/** id가 마지막으로 시작한 뒤(승인 노드면 물은 뒤, inputs를 볼 때면 지금까지) 노드들이 바꾼 앞 노드의 파일. 나중 것부터. */
function rewritesSince(store: Store, graph: GraphSpec, id: string, { inputs, working = [] }: View): { at: number; by: string; rewrote: FileEdit[] }[] {
  const events = store.events();
  const asks = graph.nodes[id]!.approve !== undefined;
  const from = inputs ? -1 : lastIndex(events, (e) => (began(e) || (asks && e.type === "ready")) && e.id === id);
  const ended = events.flatMap((e, at) => (at > from && e.type === "finish" && e.rewrote ? [{ at, by: e.id, rewrote: e.rewrote }] : []));
  const going = working.flatMap((by) => {
    const at = lastIndex(events, (e) => began(e) && e.id === by);
    const { rewrote } = by !== id && at > from ? rewroteField(store, by) : {};
    return rewrote ? [{ at, by, rewrote }] : [];
  });
  return [...ended, ...going].reverse();
}

/** now에서, id와 그 아래 노드들이 바꾼 것을 나중 것부터 되돌린다. */
function undo(store: Store, graph: GraphSpec, id: string, now: Map<string, string>, mine: (file: string) => boolean, view: View): void {
  const family = descendants(graph, [id]);
  const later = rewritesSince(store, graph, id, view);
  // 같은 때 일한 다른 갈래도 같은 변경을 적었으면 누가 한 것인지 알 수 없다. outputs에 적은 쪽의 것으로만 본다.
  const unsure = new Set(later.filter(({ by }) => !family.has(by)).flatMap(({ rewrote }) => rewrote.map(([f, , after]) => `${f}\n${after}`)));
  // inputs의 파일을 만드는 앞 노드들. 다시 만든 뒤의 내용은 새 입력이다.
  const events = view.inputs ? store.events() : [];
  const makers = view.inputs ? makersOf(graph, id).map(({ id: dep, makes }) => ({ makes, at: lastIndex(events, (e) => began(e) && e.id === dep) })) : [];
  const declares = new Map<string, ((file: string) => boolean) | undefined>();
  for (const { at, by, rewrote } of later) {
    if (!family.has(by) || (by === id && !view.inputs) || view.counts?.(by) === false) continue;
    if (!declares.has(by)) declares.set(by, graph.nodes[by]!.outputs && matcher(graph.nodes[by]!.outputs!));
    const listed = declares.get(by);
    for (const [f, before, after] of rewrote) {
      // outputs를 적은 노드가 거기 없는 파일을 바꿨으면, 그동안 사람이 고친 것일 수 있다.
      if (!mine(f) || listed?.(f) === false || makers.some((m) => m.at > at && m.makes(f))) continue;
      const cur = now.get(f) ?? null;
      const same = cur === after && (listed || !unsure.has(`${f}\n${after}`));
      // 앞 노드가 만든 파일을 고쳐 내놓은 뒤에 사람이 또 고친 것은 이 노드의 입력이 아니라 결과가 바뀐 것이다.
      const answers = cur !== null && listed && (by === id ? makers.some((m) => m.makes(f)) : view.answersFor?.(by));
      if (!same && !answers) continue;
      if (before === null) now.delete(f);
      else now.set(f, before);
    }
  }
}

/** id가 마지막으로 시작한 뒤 그 아래 agent 노드가 일하는 동안 바뀐 파일. 명령으로 다시 만들면 에이전트와 사람이 한 일을 되찾을 수 없다. */
export function changedByAgents(store: Store, graph: GraphSpec, id: string, working: string[]): Set<string> {
  const family = descendants(graph, [id]);
  return new Set(rewritesSince(store, graph, id, { working }).flatMap(({ by, rewrote }) => (by !== id && family.has(by) && graph.nodes[by]!.agent !== undefined ? rewrote.map(([f]) => f) : [])));
}

/** patterns에 걸리는 파일의 지금 내용. 단, 아래 노드들이 고친 것은 고치기 전의 내용이다. */
export function withoutLater(store: Store, graph: GraphSpec, id: string, patterns: string[], view: View = {}): FileHashes {
  const now = new Map(hashInputs(store.root, patterns));
  undo(store, graph, id, now, matcher(patterns), view);
  return [...now].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 승인 노드 앞의 노드들이 적은 파일(files)을, 승인받은 뒤의 작업이 고치기 전의 내용으로 돌려준다. */
export function beforeApproved(store: Store, graph: GraphSpec, id: string, files: FileHashes, patterns: string[], working: string[]): Map<string, string> {
  const now = new Map(files);
  const listed = new Set(now.keys());
  const made = matcher(patterns);
  undo(store, graph, id, now, (f) => listed.has(f) || made(f), { working });
  return now;
}

/** outputs를 적은 앞 노드들. */
function makersOf(graph: GraphSpec, id: string): { id: string; makes: (file: string) => boolean }[] {
  return [...ancestors(graph, id)].flatMap((dep) => {
    const outputs = graph.nodes[dep]!.outputs;
    return outputs ? [{ id: dep, makes: matcher(outputs) }] : [];
  });
}

/** events의 i번째 뒤로 다시 시작한 앞 노드들. */
const makersSince = (graph: GraphSpec, id: string, events: TimedEvent[], i: number) =>
  makersOf(graph, id).filter((maker) => lastIndex(events, (e) => began(e) && e.id === maker.id) > i);

/** 이 노드가 끝난 뒤 앞 노드가 다시 시작해서, 지금 내용을 누가 고친 것으로 볼 수 없는 파일인가. */
export function remadeSince(store: Store, graph: GraphSpec, id: string): (file: string) => boolean {
  const events = store.events();
  const makers = makersSince(graph, id, events, lastIndex(events, (e) => e.type === "finish" && e.id === id && e.status === "succeeded"));
  return (file) => makers.some(({ makes }) => makes(file));
}

/** key로 낸 결과가 고쳐 둔 것을 그 뒤에 앞 노드가 다시 만들어 지웠으면, 그 파일과 지운 노드. 결과를 그대로 쓰면 고친 내용 없이 끝난 것이 된다. */
export function overwritten(store: Store, graph: GraphSpec, id: string, key: string): { by: string; files: string[] } | undefined {
  const events = store.events();
  const i = lastIndex(events, (e) => e.type === "finish" && e.id === id && e.status === "succeeded" && e.key === key);
  const made = events[i];
  if (made?.type !== "finish" || !made.rewrote) return undefined;
  const makers = makersSince(graph, id, events, i);
  if (makers.length === 0) return undefined;
  const left = new Map(made.rewrote.map(([f, , after]) => [f, after]));
  const now = new Map([...left.keys()].filter((f) => existsSync(join(store.root, f))).map((f) => [f, hashNow(join(store.root, f))]));
  undo(store, graph, id, now, (f) => left.has(f), {});
  for (const { id: by, makes } of makers) {
    const files = [...left].filter(([f, after]) => makes(f) && (now.get(f) ?? null) !== after).map(([f]) => f);
    if (files.length) return { by, files };
  }
  return undefined;
}

/** 파일을 마지막으로 만든 agent 노드로서, 그 뒤의 수정을 자기 결과로 받아들이는가 (hand-edits.ts). */
export const acceptsEdits = (node: NodeSpec): boolean => node.agent !== undefined && node.outputs !== undefined;
