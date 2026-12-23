import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Refusal } from "./assign.js";
import { mshCommand } from "./commands.js";
import type { Event, ReplyVia } from "./events.js";
import { ancestors, nodeKind } from "./graph.js";
import { keyMaterial, sha256, type KeyMaterial } from "./hash.js";
import { patchGraph } from "./patch.js";
import { depOutputs, deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import { limitSummary } from "./summary-limit.js";

/**
 * 사용자 승인 노드(approve)의 물음과 답.
 *
 * 승인은 결과가 아니라 "그때 본 것"에 대한 사용자의 판단이라 노드 캐시(store.cache)를 쓰지 않는다.
 * 물을 때마다 물음(Ask)이 하나 생기고, 답은 그 물음의 id로만 받는다. 물음은 다음 중 하나면 사라진다 (state.ts):
 * - 위쪽 노드 중 하나라도 다시 실행됐다. 요약이나 출력이 같아도 사용자가 본 것과 같다는 보장이 없다.
 * - 이 노드를 다시 돌리거나(rerun) 지우거나, 계획을 바꿨다.
 * 위쪽이 모두 캐시로 넘어갔고 근거(key)도 같으면 msh run을 다시 불러도 물음과 답을 그대로 쓴다.
 */
export function approvalBasis(root: string, state: GraphState, id: string): { key: string; material: KeyMaterial } {
  const graph = state.graph!;
  const material = keyMaterial(root, graph.nodes[id]!, depOutputs(state, id), null, id);
  // 위쪽이 이전 입력으로 되돌아가 옛 캐시를 쓴 경우: 실행은 없었지만 사용자가 본 것과 다르다.
  const upstream = [...ancestors(graph, id)].sort().map((dep) => {
    const ns = state.nodes.get(dep);
    return [dep, ns?.status === "skipped" ? "skipped" : ns?.key, ns?.outputHash];
  });
  return { key: sha256(JSON.stringify([material, upstream])), material };
}

/** 준비된 승인 노드에 기록할 것: 아직 유효한 답이 있으면 그 답, 없으면 물음. */
export function askOrReuse(root: string, state: GraphState, id: string): { event: Event; material: KeyMaterial; key: string; reused: boolean } {
  const { key, material } = approvalBasis(root, state, id);
  const ask = state.asks.get(id);
  const valid = ask?.key === key ? ask : undefined;
  if (valid?.answer) {
    return { event: { type: "finish", id, status: "cached", key, ...valid.answer, rev: state.rev }, material, key, reused: true };
  }
  return { event: { type: "ready", id, key, ask: valid?.id ?? randomUUID(), rev: state.rev }, material, key, reused: false };
}

export interface PendingApproval {
  id: string;
  question: string;
  ask: string;
  /** 사용자가 승인했을 때, 거절했을 때 리드가 기록하는 명령. */
  approve: string;
  reject: string;
}

/** 지금 사용자의 답을 기다리는 물음. wait, status, show가 이것을 쓴다. */
export function pendingApprovals(state: GraphState, graph?: string): PendingApproval[] {
  return [...state.nodes].flatMap(([id, ns]) => {
    const ask = state.asks.get(id);
    const question = state.graph?.nodes[id]?.approve;
    if (ns.status !== "ready" || !ask || question === undefined) return [];
    return [{
      id, question, ask: ask.id,
      approve: mshCommand(`approve ${id} --ask ${ask.id} --answer "..."`, graph),
      reject: mshCommand(`reject ${id} --ask ${ask.id} --reason "..."`, graph),
    }];
  });
}

/**
 * 사용자의 답을 기록한다. 답하는 사이 근거가 바뀌었으면(선언한 inputs) 기록하지 않고 다시 묻는다: reasked.
 * 거절은 실패로 남아 아래를 막는다. fixes가 있으면 거절 이유를 노트로 붙여 그 노드를 다시 돌린다.
 */
export function answerApproval(store: Store, id: string, opts: { ask: string; approved: boolean; text: string; via?: ReplyVia }): { reasked: boolean; sentBack: string[] } {
  return store.withLock(() => {
    const state = deriveState(store.events());
    const node = state.graph?.nodes[id];
    if (!node || nodeKind(node) !== "approval") throw new Refusal("not-approval", `not an approval node: ${id}`);
    const ns = state.nodes.get(id)!;
    if (ns.status !== "ready" || state.asks.get(id)?.id !== opts.ask) {
      const now = ns.status === "ready" ? "it was asked again because something before it ran again" : `it is now ${ns.status}`;
      throw new Refusal("old-ask", `that question for ${id} is no longer open (${now}). Nothing was recorded; check ${mshCommand("status")} and ask the user again if it is open.`);
    }
    const { key } = approvalBasis(store.root, state, id);
    if (key !== ns.key) {
      store.append({ type: "requeue", ids: [id] });
      return { reasked: true, sentBack: [] };
    }
    writeFileSync(store.logPath(id), opts.text);
    // 물음마다 출력이 다르다: 같은 말로 다시 승인해도 아래 노드는 새로 승인받은 것에 대해 다시 돈다.
    const outputHash = sha256(JSON.stringify([opts.ask, opts.approved, opts.text]));
    store.append({ type: "finish", id, status: opts.approved ? "succeeded" : "failed", key, outputHash, summary: limitSummary(opts.text), ask: opts.ask, ...(opts.via ? { via: opts.via } : {}) });
    const targets = opts.approved || node.fixes === undefined ? [] : [node.fixes].flat();
    if (targets.length) {
      const note = `The user did not approve this (${id}: ${node.approve}). Their answer:\n${opts.text}`;
      patchGraph(store, targets.map((t) => ({ op: "rerun" as const, id: t, note })));
    }
    return { reasked: false, sentBack: targets };
  });
}
