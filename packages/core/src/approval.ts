import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { approvalBasis, changedSinceAsked, holds, newsSinceLastAsk, keepApproved } from "./approval-files.js";
import { Refusal } from "./assign.js";
import { cacheLookup } from "./cache-reuse.js";
import { mshCommand } from "./commands.js";
import type { AskNews, Event, ReplyVia } from "./events.js";
import { ancestors, descendants, nodeKind } from "./graph.js";
import { sha256, type KeyMaterial } from "./hash.js";
import { changedInputs, readKeyRecord } from "./key-record.js";
import { outdatedBefore, workAfter } from "./outdated.js";
import { optionsOf, type ApprovalOption } from "./options.js";
import { patchGraph } from "./patch.js";
import { resolveNodeRunner } from "./runners.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import { limitSummary } from "./summary-limit.js";
import type { NodeSpec } from "./types.js";

/**
 * 사용자 승인 노드(approve)의 물음과 답.
 *
 * 승인은 결과가 아니라 "그때 본 것"에 대한 사용자의 판단이라 노드 캐시(store.cache)를 쓰지 않는다.
 * 물을 때마다 물음(Ask)이 하나 생기고, 답은 그 물음의 id로만 받는다. 물음은 다음 중 하나면 사라진다 (state.ts):
 * - 위쪽 노드 중 하나라도 다시 실행됐다. 요약이나 출력이 같아도 사용자가 본 것과 같다는 보장이 없다.
 * - 이 노드를 다시 돌리거나(rerun) 지우거나, 계획을 바꿨다.
 * 위쪽이 모두 캐시로 넘어갔고 근거(key)도 같으면 msh run을 다시 불러도 물음과 답을 그대로 쓴다.
 *
 * 통과한 검사와 승인은 그때의 파일에 대한 것이다. 그래서 묻기 전에는 본 뒤에 파일이 바뀐 확인을 먼저 다시 하고 (outdated.ts),
 * 물은 뒤에는 이 승인이 미치는 파일이 그대로인지 본다 (approval-files.ts).
 */
const CHECK_ROUNDS = 2;
/** 물음과 함께 적어 두는 파일 이름의 수. */
const NAMED = 50;

/** 지난번에 물은 뒤(또는 계획을 고치거나 msh run을 다시 부른 뒤) 이 승인을 묻기 전에 그 노드를 몇 번이나 다시 확인했나. */
function recheckedTimes(store: Store, id: string): Map<string, number> {
  const times = new Map<string, number>();
  const events = store.events();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "plan" || e.type === "patch" || (e.type === "reset" && !e.ids) || (e.type === "ready" && e.id === id)) break;
    if (e.type === "reset" && e.before === id) for (const x of e.ids!) times.set(x, (times.get(x) ?? 0) + 1);
  }
  return times;
}

/**
 * 묻기 전에 다시 할 확인. 확인하는 동안 파일이 계속 바뀌면(명령이 자기 입력을 고치는 경우 등) 끝나지 않으므로
 * 명령은 두 번, 리뷰와 그 뒤의 명령까지 되풀이하는 것은 한 번만 하고, 남은 파일은 사용자에게 알린다.
 */
function recheckFirst(store: Store, state: GraphState, id: string): { ids: string[]; unchecked: string[] } {
  const times = recheckedTimes(store, id);
  const ids = new Set<string>();
  const unchecked = new Set<string>();
  for (const { id: dep, files, after } of outdatedBefore(store, state, id)) {
    const rounds = state.graph!.nodes[dep]!.run === undefined || after.length > 0 ? 1 : CHECK_ROUNDS;
    if ((times.get(dep) ?? 0) < rounds) for (const x of [dep, ...after]) ids.add(x);
    else for (const f of files) unchecked.add(f);
  }
  return { ids: [...ids], unchecked: [...unchecked].sort() };
}

/** 준비된 승인 노드에서 할 일. */
export type ApprovalStep =
  /** 기록할 것: 아직 유효한 답이 있으면 그 답, 없으면 물음. */
  | { kind: "record"; event: Event; material: KeyMaterial; key: string; reused: boolean; /** 기록한 뒤 부른다: 이 물음이 미치는 파일을 적어 둔다. */ keep: () => void }
  /** 묻기 전에 다시 할 확인이 있다. */
  | { kind: "recheck"; event: Event }
  /** 앞의 확인을 다시 하는 중이다. */
  | { kind: "wait" };

export function askOrReuse(store: Store, state: GraphState, id: string): ApprovalStep {
  // 확인만 따로 다시 할 때는 그 사이의 노드가 끝난 채로 있어, 바로 앞 노드만 보고는 다 됐는지 알 수 없다.
  if ([...ancestors(state.graph!, id)].some((dep) => ["pending", "ready", "running", "claimed"].includes(state.nodes.get(dep)?.status ?? ""))) return { kind: "wait" };
  const basis = approvalBasis(store, state, id);
  const { key, material, files } = basis;
  const ask = state.asks.get(id);
  const valid = ask && holds(store, state, id, ask, basis) ? ask : undefined;
  if (valid?.answer) {
    return { kind: "record", event: { type: "finish", id, status: "cached", key, ...valid.answer, rev: state.rev }, material, key, reused: true, keep: () => {} };
  }
  if (valid) {
    const { id: open, key: _key, answer: _answer, ...news } = valid;
    return { kind: "record", event: { type: "ready", id, key, ask: open, rev: state.rev, ...news }, material, key, reused: false, keep: () => {} };
  }
  const { ids, unchecked } = recheckFirst(store, state, id);
  if (ids.length > 0) return { kind: "recheck", event: { type: "reset", ids, before: id } };
  const { changed, during, continues } = newsSinceLastAsk(store, state, id, files);
  const fresh = randomUUID();
  return {
    kind: "record", material, key, reused: false,
    event: { type: "ready", id, key, ask: fresh, rev: state.rev, ...(changed.length ? { changed: changed.slice(0, NAMED) } : {}), ...(unchecked.length ? { unchecked: unchecked.slice(0, NAMED) } : {}), ...(during ? { during } : {}), ...(continues ? { continues } : {}) },
    keep: () => keepApproved(store, state, id, fresh, files),
  };
}

export interface PendingApproval extends AskNews {
  id: string;
  question: string;
  ask: string;
  /** 사용자가 고를 안과, 추천하는 것의 값. */
  options?: ApprovalOption[];
  recommend?: string;
  /** 사용자가 승인했을 때, 거절했을 때 리드가 기록하는 명령. */
  approve: string;
  reject: string;
}

/** 지금 사용자의 답을 기다리는 물음. wait, status, show가 이것을 쓴다. */
export function pendingApprovals(state: GraphState, graph?: string): PendingApproval[] {
  return [...state.nodes].flatMap(([id, ns]) => {
    const ask = state.asks.get(id);
    const node = state.graph?.nodes[id];
    const question = node?.approve;
    if (ns.status !== "ready" || !ask || question === undefined) return [];
    const options = optionsOf(node!);
    return [{
      id, question, ask: ask.id,
      ...(options.length ? { options } : {}),
      ...(node!.recommend !== undefined ? { recommend: node!.recommend } : {}),
      approve: mshCommand(`approve ${id} --ask ${ask.id}${options.length ? ' --option "..."' : ""} --answer "..."`, graph),
      ...(ask.changed ? { changed: ask.changed } : {}),
      ...(ask.unchecked ? { unchecked: ask.unchecked } : {}),
      ...(ask.during ? { during: ask.during } : {}),
      reject: mshCommand(`reject ${id} --ask ${ask.id} --reason "..."`, graph),
    }];
  });
}

/** 승인하며 고른 안. 고를 것이 없는 물음이면 없다. */
function pickOf(node: NodeSpec, id: string, choice: string | undefined): ApprovalOption | undefined {
  const options = optionsOf(node);
  const picked = options.find((option) => option.value === choice);
  if (picked || (!options.length && choice === undefined)) return picked;
  if (!options.length) throw new Error(`${id} has no options to choose from`);
  throw new Error(`${choice === undefined ? `${id} needs a choice` : `${JSON.stringify(choice)} is not one of the options of ${id}`}: ${options.map((option) => JSON.stringify(option.value)).join(", ")}`);
}

/**
 * 물은 뒤 파일이 바뀐 위쪽 명령과 리뷰. 바뀐 파일로 다시 확인해야 한다.
 * 파일을 고치는 agent 노드와, 그 작업이 이어받은 리뷰는 넣지 않는다: 끝난 작업을 다시 맡기면 사용자가 방금 고친 것을 덮을 수 있다. 바뀐 파일을 알리고 다시 묻는 것으로 한다.
 * asked가 없으면(기록하기 전에 워커가 죽었거나 예전 버전이 물었으면) 모두 다시 평가한다. 바뀌지 않은 것은 캐시로 넘어간다.
 */
function outdatedChecks(state: GraphState, id: string, asked: KeyMaterial | undefined, now: KeyMaterial): string[] {
  const before = new Map(asked?.upstreamFiles);
  const upstream = ancestors(state.graph!, id);
  const checks = (dep: string) => state.graph!.nodes[dep]!.run !== undefined || (state.graph!.nodes[dep]!.reviewOf !== undefined && workAfter(state, dep, upstream).length === 0);
  return (now.upstreamFiles ?? []).filter(([dep, files]) => checks(dep) && before.get(dep) !== files).map(([dep]) => dep);
}

/**
 * 물은 뒤 고친 산출물을 결과로 받아들일 agent 노드(hand-edits.ts)와, 거기서 승인까지의 명령. 승인하기 전에 함께 반영한다.
 * 그러지 않으면 승인한 뒤의 msh run이 고친 것을 그제야 반영하면서, 사용자가 이미 보고 승인한 내용을 한 번 더 묻는다.
 * 사이에 다른 agent 노드가 있으면 끝난 작업을 다시 맡기게 되므로 넣지 않는다.
 */
function editedWork(store: Store, state: GraphState, id: string): string[] {
  const graph = state.graph!;
  const before = ancestors(graph, id);
  return [...before].flatMap((dep) => {
    const node = graph.nodes[dep]!;
    if (node.agent === undefined || !node.outputs || !cacheLookup(store, state, dep, resolveNodeRunner(graph, node)).edits) return [];
    const between = [...descendants(graph, [dep])].filter((d) => before.has(d));
    return between.some((d) => d !== dep && graph.nodes[d]!.agent !== undefined) ? [] : between;
  });
}

export interface ApprovalAnswer {
  /** 물은 뒤 근거가 바뀌어 승인을 기록하지 않았다. 바뀐 것을 다시 확인한 뒤 새로 묻는다. */
  reasked: boolean;
  /** reasked일 때: 바뀐 파일과, 다시 확인하는 노드. */
  changed: string[];
  rechecks: string[];
  /** 거절 이유를 붙여 다시 돌리는 노드. */
  sentBack: string[];
}

/**
 * 사용자의 답을 기록한다. 답하는 사이 이 승인이 미치는 파일이 바뀌었으면 승인을 기록하지 않고,
 * 그 파일을 읽는 위쪽 명령부터 다시 평가한 뒤 다시 묻는다: reasked.
 * 고를 안이 있는 물음은 하나를 골라야 승인되고(choice), 고른 값은 result로, 그 글은 요약 맨 앞에 남는다.
 * 거절은 근거가 바뀌었어도 받는다. 아래로 나아가는 것이 없고, 사용자가 적은 이유를 잃지 않아야 한다.
 * 거절은 실패로 남아 아래를 막는다. fixes가 있으면 거절 이유를 노트로 붙여 그 노드를 다시 돌린다.
 */
export function answerApproval(store: Store, id: string, opts: { ask: string; approved: boolean; text: string; choice?: string; via?: ReplyVia }): ApprovalAnswer {
  return store.withLock(() => {
    const state = deriveState(store.events());
    const node = state.graph?.nodes[id];
    if (!node || nodeKind(node) !== "approval") throw new Refusal("not-approval", `not an approval node: ${id}`);
    const ns = state.nodes.get(id)!;
    if (ns.status !== "ready" || state.asks.get(id)?.id !== opts.ask) {
      const now = ns.status === "ready" ? "it was asked again because something before it ran again" : `it is now ${ns.status}`;
      throw new Refusal("old-ask", `that question for ${id} is no longer open (${now}). Nothing was recorded; check ${mshCommand("status")} and ask the user again if it is open.`);
    }
    const choice = opts.approved ? pickOf(node, id, opts.choice) : undefined;
    const key = ns.key!;
    if (opts.approved) {
      const now = approvalBasis(store, state, id);
      const ask = state.asks.get(id)!;
      if (!holds(store, state, id, ask, now)) {
        const record = readKeyRecord(store, id);
        // 위쪽 파일을 적지 않던 버전(0.1.4까지)의 기록과는 견줄 수 없다.
        const asked = record?.key === key && !record.material.upstreamFiles === !now.material.upstreamFiles ? record.material : undefined;
        const rechecks = outdatedChecks(state, id, asked, now.material);
        store.append({ type: "reset", ids: [...new Set([...editedWork(store, state, id), ...descendants(state.graph!, [...rechecks, id])])] });
        return { reasked: true, changed: [...new Set([...(asked ? changedInputs(asked, now.material) : []), ...changedSinceAsked(store, state, id, ask, now.files)])].sort(), rechecks, sentBack: [] };
      }
    }
    const text = [choice?.text, opts.text].filter(Boolean).join("\n\n");
    writeFileSync(store.logPath(id), text);
    // 물음마다 출력이 다르다: 같은 말로 다시 승인해도 아래 노드는 새로 승인받은 것에 대해 다시 돈다.
    // 이어 가는 물음에 같은 안으로 승인하면 앞의 답 그대로다: 이미 끝낸 명령은 되풀이하지 않는다.
    const continues = state.asks.get(id)!.continues;
    const outputHash = opts.approved && continues && continues.result === choice?.value ? continues.outputHash : sha256(JSON.stringify([opts.ask, opts.approved, opts.text, ...(choice ? [choice.value] : [])]));
    store.append({ type: "finish", id, status: opts.approved ? "succeeded" : "failed", key, outputHash, summary: limitSummary(text), ask: opts.ask, ...(choice ? { result: choice.value } : {}), ...(opts.via ? { via: opts.via } : {}) });
    const targets = opts.approved || node.fixes === undefined ? [] : [node.fixes].flat();
    if (targets.length) {
      const note = `The user did not approve this (${id}: ${node.approve}). Their answer:\n${opts.text}`;
      patchGraph(store, targets.map((t) => ({ op: "rerun" as const, id: t, note })));
    }
    return { reasked: false, changed: [], rechecks: [], sentBack: targets };
  });
}
