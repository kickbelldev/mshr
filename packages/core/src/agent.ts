import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hashOutputs, sha256 } from "./hash.js";
import { detectTouched, isolationOf, snapshotClaim } from "./members.js";
import { addNote } from "./notes.js";
import { canTake, routeOf } from "./runners.js";
import { deriveState, upstreamOf, type GraphState, type Upstream } from "./state.js";
import { planOps, resultSpec } from "./reshape.js";
import type { Store } from "./store.js";

export interface AgentTask {
  id: string;
  instruction: string;
  /** 직접 의존 노드의 결과 요약. 원문은 msh show <id> --log. */
  upstream: Upstream[];
  /** 이 노드가 남길 결과(JSON)의 설명. 있으면 msh done --result로 넘긴다. */
  result?: string;
  /** msh rerun --note로 받은 피드백. */
  note?: string;
  team?: string;
  role?: string;
  /** 팀이 책임지는 파일. */
  owns?: string[];
}

export interface ClaimOptions {
  /** 이 노드만. */
  only?: string;
  /** claim하는 멤버. 생략하면 리드(호스트): 팀이 없는 노드만. */
  member?: { name: string; team: string; roles: string[] };
  /** 멤버가 아닌 claim의 이름 (클라이언트 서브에이전트에게 넘길 때, 예: claude-code). */
  as?: string;
  /** 이 시각(ISO)까지 msh done이 없으면 claim이 풀린다 (releaseExpired). */
  until?: string;
}

/** 준비된 agent 노드 하나를 claim한다. 없으면 null. */
export function claimNext(store: Store, opts: ClaimOptions = {}): AgentTask | null {
  const { only, member } = opts;
  const by = member?.name ?? opts.as;
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return null;
    const id = [...state.nodes].find(
      ([nid, ns]) =>
        ns.status === "ready" &&
        (!only || nid === only) &&
        (member ? canTake(graph, graph.nodes[nid]!, member) : only !== undefined || routeOf(graph, graph.nodes[nid]!).kind === "lead"),
    )?.[0];
    if (!id) return null;
    const token = randomUUID();
    store.append({ type: "claim", id, token, ...(by ? { by } : {}), ...(opts.until ? { until: opts.until } : {}) });
    if (deriveState(store.events()).nodes.get(id)?.claimToken !== token) continue;
    const team = graph.nodes[id]!.team;
    // 같은 폴더에서 일하는 팀 노드: 끝날 때 경계 침범을 가려내려고 지금 바뀌어 있는 파일을 적어 둔다.
    if (team && graph.teams && isolationOf(graph, team) === "shared") snapshotClaim(store, id);
    return describeTask(state, id, store);
  }
  return null;
}

/** agent 노드의 작업 내용 (claim 없이). */
export function describeTask(state: GraphState, id: string, store?: Store): AgentTask | null {
  const node = state.graph?.nodes[id];
  if (!node || node.agent === undefined) return null;
  {
    return {
      id,
      instruction: node.agent ?? "",
      note: state.nodes.get(id)?.note,
      ...(node.team ? { team: node.team, owns: state.graph?.teams?.[node.team]?.owns ?? [] } : {}),
      ...(node.role ? { role: node.role } : {}),
      ...(resultSpec(node) ? { result: resultSpec(node) } : {}),
      upstream: upstreamOf(state, id, store && ((dep) => store.outputLog(dep))),
    };
  }
}

export interface CompleteOptions {
  summary?: string;
  outputFile?: string;
  /** 이 작업이 바꾼 파일을 정확히 알 때 (worktree). */
  files?: string[];
  /** 구조화된 결과 (JSON). 노드에 result가 선언돼 있으면 필요하다. */
  result?: unknown;
}

/** agent 노드를 성공으로 마친다. 요약과 출력 파일이 출력 해시가 된다. */
export function completeAgent(store: Store, id: string, opts: CompleteOptions): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  // failed도 받는다: 러너가 실패로 판정했지만 결과가 괜찮을 때 덮어쓴다.
  if (!["claimed", "ready", "failed"].includes(ns.status)) throw new Error(`node ${id} is ${ns.status}, not claimed`);
  const node = state.graph!.nodes[id]!;
  if (resultSpec(node) && opts.result === undefined) {
    throw new Error(`node ${id} must hand over a result: ${resultSpec(node)}. Use msh done ${id} --result '<json>' (or --result-file f)`);
  }
  if (node.planner) {
    const p = planOps(state.graph!, id, opts.result);
    if (p.error) throw new Error(`${id}: ${p.error}`);
  }
  const summary = opts.summary ?? "done";
  const output = opts.outputFile ? readFileSync(opts.outputFile, "utf8") : "";
  const logPath = store.logPath(id);
  writeFileSync(logPath, output || summary);
  const withResult = opts.result !== undefined ? { result: opts.result } : {};
  // 선언한 산출물이 없으면 받지 않는다. 있으면 그 내용이 출력 해시에 들어간다.
  const files = node.outputs ? hashOutputs(store.root, node.outputs) : undefined;
  if (files === null) throw new Error(`node ${id} declares outputs ${node.outputs!.join(", ")}, but no file matches. Write them, then msh done again (or msh fail ${id})`);
  const outputHash = sha256(`${summary}\n${output}${opts.result !== undefined ? `\n${JSON.stringify(opts.result)}` : ""}${files ? `\noutputs ${files}` : ""}`);
  if (ns.key) store.cachePut(ns.key, { outputHash, summary, ...withResult, ...(files ? { outputs: files } : {}) }, logPath);
  store.append({ type: "finish", id, status: "succeeded", key: ns.key, outputHash, summary, ...withResult });
  if (node.askedBy && node.role) {
    addNote(store, node.role, `Q from ${node.askedBy}: ${node.agent}\nA from ${ns.claimedBy ?? "lead"}: ${summary}`, ns.claimedBy ?? "lead");
  }
  if (ns.claimedAt && node.team) {
    const t = detectTouched(store, state, id, ns.claimedAt, opts.files);
    if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
  }
}

export function failAgent(store: Store, id: string, reason?: string): void {
  const state = deriveState(store.events());
  const ns = state.nodes.get(id);
  if (!ns || state.graph?.nodes[id]?.agent === undefined) throw new Error(`not an agent node: ${id}`);
  if (ns.status !== "claimed" && ns.status !== "ready") throw new Error(`node ${id} is ${ns.status}, not claimed`);
  store.append({ type: "finish", id, status: "failed", key: ns.key, summary: reason ?? "failed" });
}
