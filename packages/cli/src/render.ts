import type { AgentTask, GraphState, NodeStatus, TimedEvent } from "@mshr/core";

const MARK: Record<NodeStatus, string> = {
  pending: " ",
  ready: "?",
  claimed: "@",
  running: "~",
  succeeded: "✓",
  cached: "✓",
  failed: "✗",
  blocked: "-",
};

export type WaitReason = "agent" | "failed" | "done" | "idle" | "timeout";

/** msh wait가 지금 반환해야 하면 그 이유. */
export function waitReason(state: GraphState, newEvents: TimedEvent[], idle: boolean): WaitReason | null {
  const statuses = [...state.nodes.values()].map((n) => n.status);
  if (statuses.includes("ready")) return "agent";
  if (newEvents.some((e) => e.type === "finish" && e.status === "failed")) return "failed";
  if (statuses.length > 0 && statuses.every((s) => s === "succeeded" || s === "cached")) return "done";
  if (idle) return "idle";
  return null;
}

export function statusJson(state: GraphState) {
  return {
    nodes: Object.fromEntries(
      [...state.nodes].map(([id, ns]) => [id, { status: ns.status, exitCode: ns.exitCode, summary: ns.summary }]),
    ),
  };
}

export function renderStatus(state: GraphState): string {
  if (!state.graph) return "no graph";
  const counts = new Map<string, number>();
  for (const ns of state.nodes.values()) counts.set(ns.status, (counts.get(ns.status) ?? 0) + 1);
  const header = `${state.nodes.size} nodes: ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ")}`;
  const width = Math.max(...[...state.nodes.keys()].map((id) => id.length));
  const rows = [...state.nodes].map(([id, ns]) => {
    const node = state.graph!.nodes[id]!;
    let detail = "";
    if (ns.status === "blocked") detail = `needs ${(node.needs ?? []).join(", ")}`;
    else if (ns.status === "ready" || ns.status === "claimed") detail = `agent: ${oneLine(node.agent ?? "")}`;
    else if (ns.summary) detail = lastLine(ns.summary);
    return `${MARK[ns.status]} ${id.padEnd(width)}  ${ns.status.padEnd(9)} ${detail}`.trimEnd();
  });
  return [header, ...rows].join("\n");
}

export function renderTask(task: AgentTask): string {
  const lines = [`node: ${task.id}`, `instruction: ${task.instruction}`];
  if (task.upstream.length > 0) {
    lines.push("upstream:");
    for (const u of task.upstream) {
      lines.push(`  ${u.id} (${u.status}):`, ...u.summary.split("\n").map((l) => `    ${l}`));
    }
  }
  lines.push(`when finished: msh done ${task.id} --summary "..."  (or msh fail ${task.id} --reason "...")`);
  return lines.join("\n");
}

const oneLine = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}...` : s).replace(/\s+/g, " ");
const lastLine = (s: string) => oneLine(s.split("\n").at(-1) ?? "");
