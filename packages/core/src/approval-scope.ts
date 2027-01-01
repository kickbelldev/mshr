import { nodeKind } from "./graph.js";
import { isOk } from "./node-state.js";
import type { GraphState } from "./state.js";

/** 승인 노드의 id와 그 답의 출력 해시. 해시에는 물음 id가 들어 있어 다시 승인하면 달라진다. */
export type GivenApproval = [id: string, answer: string];

/**
 * 이 run 노드를 돌려도 된다고 한 승인들. 승인 노드를 바로 기다리거나, run 노드만 거쳐 이어지면 그 승인으로 하는 일이다.
 * agent 노드에서 끊는다: 그 뒤의 명령은 승인받은 일이 아니라 에이전트가 고친 파일을 보는 검사일 수 있다.
 * 조건(when) 때문에 묻지 않고 건너뛴 승인은 세지 않는다.
 */
export function approvalsFor(state: Pick<GraphState, "graph" | "nodes">, id: string): { direct: GivenApproval[]; through: GivenApproval[] } {
  const nodes = state.graph!.nodes;
  const seen = new Set<string>();
  const direct: GivenApproval[] = [];
  const through: GivenApproval[] = [];
  const walk = (at: string, found: GivenApproval[]) => {
    for (const dep of nodes[at]?.needs ?? []) {
      const node = nodes[dep];
      if (!node || seen.has(dep)) continue;
      const kind = nodeKind(node);
      if (kind === "agent") continue;
      seen.add(dep);
      if (kind === "run") continue;
      const ns = state.nodes.get(dep);
      if (ns && isOk(ns.status) && ns.outputHash) found.push([dep, ns.outputHash]);
    }
  };
  if (nodeKind(nodes[id]!) !== "run") return { direct, through };
  walk(id, direct);
  // seen은 도는 동안 늘어난다: run 노드를 거쳐 닿는 곳까지 이어서 본다.
  for (const dep of seen) if (nodeKind(nodes[dep]!) === "run") walk(dep, through);
  return { direct, through: through.sort(([a], [b]) => (a < b ? -1 : 1)) };
}
