import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "./hash.js";
import { poolOf } from "./runners.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";

export interface AgentTask {
  id: string;
  instruction: string;
  /** 직접 의존 노드의 결과 요약. 원문은 msh show <id> --log. */
  upstream: { id: string; status: string; summary: string }[];
  /** msh rerun --note로 받은 피드백. */
  note?: string;
}

export interface ClaimOptions {
  /** 이 노드만. */
  only?: string;
  /** 이 풀의 노드만. 생략하면 풀이 없는(호스트 몫) 노드만. */
  pool?: string;
  /** claim하는 세션 이름. */
  by?: string;
}

/** 준비된 agent 노드 하나를 claim한다. 없으면 null. */
export function claimNext(store: Store, opts: ClaimOptions = {}): AgentTask | null {
  const { only, pool, by } = opts;
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return null;
    const id = [...state.nodes].find(
      ([nid, ns]) =>
        ns.status === "ready" && (!only || nid === only) && (only || poolOf(graph, graph.nodes[nid]!) === pool),
    )?.[0];
    if (!id) return null;
    const token = randomUUID();
    store.append({ type: "claim", id, token, ...(by ? { by } : {}) });
    if (deriveState(store.events()).nodes.get(id)?.claimToken !== token) continue;
    return describeTask(state, id);
  }
  return null;
}

/** agent 노드의 작업 내용 (claim 없이). */
export function describeTask(state: GraphState, id: string): AgentTask | null {
  const node = state.graph?.nodes[id];
  if (!node || node.agent === undefined) return null;
  {
    return {
      id,
      instruction: node.agent ?? "",
      note: state.nodes.get(id)?.note,
      upstream: (node.needs ?? []).map((dep) => {
        const ns = state.nodes.get(dep);
        return { id: dep, status: ns?.status ?? "pending", summary: ns?.summary ?? "" };
      }),
    };
  }
}

export interface CompleteOptions {
  summary?: string;
  outputFile?: string;
}

/** agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다. */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  // failed도 받는다: 러너가 실패로 판정했지만 결과가 괜찮을 때 덮어쓴다.
  if (!["claimed", "ready", "failed"].includes(ns.status)) throw new Error(`node ${id} is ${ns.status}, not claimed`);
  const summary = opts.summary ?? "done";
  const output = opts.outputFile ? readFileSync(opts.outputFile, "utf8") : "";
  const logPath = store.logPath(id);
  writeFileSync(logPath, output || summary);
  const outputHash = sha256(`${summary}\n${output}`);
  if (ns.key) store.cachePut(ns.key, { outputHash, summary }, logPath);
  store.append({ type: "finish", id, status: "succeeded", key: ns.key, outputHash, summary });
}

export function failAgent(store: Store, id: string, reason?: string): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  if (ns.status !== "claimed" && ns.status !== "ready") throw new Error(`node ${id} is ${ns.status}, not claimed`);
  store.append({ type: "finish", id, status: "failed", key: ns.key, summary: reason ?? "failed" });
}
