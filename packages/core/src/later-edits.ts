import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import type { FileEdit, TimedEvent } from "./events.js";
import { ancestors, descendants } from "./graph.js";
import { hashInputs, hashNow, inputPaths, type FileHashes } from "./hash.js";
import type { Store } from "./store.js";
import type { GraphSpec, NodeSpec } from "./types.js";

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
  /** 앞 노드의 outputs (agent 노드면 자기 inputs도). */
  of: string[];
  /** 이 노드가 적은 outputs. 적었으면 그 파일만 이 노드가 고친 것으로 본다. */
  within?: string[];
  files: FileHashes;
}

const beforePath = (store: Store, id: string) => join(store.dir, "runs", id, "before.json");

const filesIn = (root: string, { of, within }: Omit<Before, "files">): FileHashes => {
  if (!within) return hashInputs(root, of);
  const own = new Set(inputPaths(root, within));
  return inputPaths(root, of).filter((f) => own.has(f)).map((f) => [f, hashNow(join(root, f))]);
};

/** 이 노드가 고친 것으로 볼 파일의 자리. outputs를 적지 않은 명령과 리뷰는 파일을 고치는 일로 보지 않는다. */
function scopeOf(graph: GraphSpec, id: string): Omit<Before, "files"> | undefined {
  const node = graph.nodes[id]!;
  if (!node.outputs && (node.agent === undefined || node.reviewOf !== undefined || node.askedBy !== undefined)) return undefined;
  const of = [...ancestors(graph, id)].flatMap((dep) => graph.nodes[dep]!.outputs ?? []);
  if (node.agent !== undefined && node.outputs) of.push(...(node.inputs ?? []));
  return of.length ? { of: [...new Set(of)], ...(node.outputs ? { within: node.outputs } : {}) } : undefined;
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

interface View {
  /** 이 노드가 스스로 바꾼 것도 되돌린다 (agent 노드의 inputs를 견줄 때). */
  self?: boolean;
  /** 이 노드가 고친 것만 되돌린다. */
  counts?: (by: string) => boolean;
  /**
   * 이 노드가 고친 뒤에 또 바뀐 파일도 되돌린다: 마지막으로 만든 쪽이 그 노드라, 그 뒤의 수정은 그 노드의 결과를 고친 것이다.
   * 적은 outputs를 그 노드가 견주는 agent 노드에만 쓴다.
   */
  answersFor?: (by: string) => boolean;
}

/** now에서, id가 마지막으로 시작한 뒤(승인 노드면 물은 뒤) 그 아래 노드들이 바꾼 것을 나중 것부터 되돌린다. */
function undo(store: Store, graph: GraphSpec, id: string, now: Map<string, string>, mine: (file: string) => boolean, view: View): void {
  const events = store.events();
  const asks = graph.nodes[id]!.approve !== undefined;
  const from = lastIndex(events, (e) => (began(e) || (asks && e.type === "ready")) && e.id === id);
  const family = descendants(graph, [id]);
  const later = events.slice(from + 1).flatMap((e) => (e.type === "finish" && e.rewrote ? [{ by: e.id, rewrote: e.rewrote }] : []));
  // 같은 때 일한 다른 갈래도 같은 변경을 적었으면 누가 한 것인지 알 수 없다. outputs에 적은 쪽의 것으로만 본다.
  const unsure = new Set(later.filter(({ by }) => !family.has(by)).flatMap(({ rewrote }) => rewrote.map(([f, , after]) => `${f}\n${after}`)));
  for (const { by, rewrote } of later.reverse()) {
    if (!family.has(by) || (by === id && !view.self) || view.counts?.(by) === false) continue;
    const declared = graph.nodes[by]!.outputs !== undefined;
    for (const [f, before, after] of rewrote) {
      const cur = now.get(f) ?? null;
      const same = cur === after && (declared || !unsure.has(`${f}\n${after}`));
      if (!mine(f) || !(same || (by !== id && cur !== null && view.answersFor?.(by)))) continue;
      if (before === null) now.delete(f);
      else now.set(f, before);
    }
  }
}

/** patterns에 걸리는 파일의 지금 내용. 단, 아래 노드들이 고친 것은 고치기 전의 내용이다. */
export function withoutLater(store: Store, graph: GraphSpec, id: string, patterns: string[], view: View = {}): FileHashes {
  const now = new Map(hashInputs(store.root, patterns));
  undo(store, graph, id, now, matcher(patterns), view);
  return [...now].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 승인 노드 앞의 노드들이 적은 파일(files)을, 승인받은 뒤의 작업이 고치기 전의 내용으로 돌려준다. */
export function beforeApproved(store: Store, graph: GraphSpec, id: string, files: FileHashes, patterns: string[]): Map<string, string> {
  const now = new Map(files);
  const listed = new Set(now.keys());
  const made = matcher(patterns);
  undo(store, graph, id, now, (f) => listed.has(f) || made(f), {});
  return now;
}

/** events의 i번째 뒤로 이 노드의 파일을 다시 만들기 시작한 앞 노드. */
function makersSince(graph: GraphSpec, id: string, events: TimedEvent[], i: number): { id: string; makes: (file: string) => boolean }[] {
  const before = ancestors(graph, id);
  const again = new Set(events.slice(i + 1).flatMap((e) => (began(e) && before.has(e.id) ? [e.id] : [])));
  return [...again].flatMap((dep) => {
    const outputs = graph.nodes[dep]!.outputs;
    return outputs ? [{ id: dep, makes: matcher(outputs) }] : [];
  });
}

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
