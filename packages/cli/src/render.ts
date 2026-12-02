import { budgetUse, describeBudget, mshCommand, overBudget, ownerLabel, planIndex, routeOf, type AgentTask, type GraphState, type NodeStatus, type TimedEvent } from "@mshr/core";

const MARK: Record<NodeStatus, string> = {
  pending: " ",
  ready: "?",
  claimed: "@",
  running: "~",
  succeeded: "✓",
  cached: "✓",
  failed: "✗",
  blocked: "-",
  skipped: "·",
};

export type WaitReason = "agent" | "failed" | "done" | "budget" | "idle" | "timeout";

/** msh wait가 지금 반환해야 하면 그 이유. */
/**
 * events[start..]가 지난 wait 이후 새로 생긴 이벤트다.
 * 같은 노드가 직전 실패와 같은 출력으로 또 실패한 것은 새 소식이 아니므로 깨우지 않는다 (msh status에는 보인다).
 */
export function waitReason(state: GraphState, events: TimedEvent[], start: number, idle: boolean): WaitReason | null {
  const first = planIndex(events) + 1;
  start = Math.max(start, first);
  const newEvents = events.slice(start);
  // optional 노드의 실패는 아래를 막지 않으므로 깨우지 않고, 끝남 판정에서도 끝난 것으로 본다.
  const optional = (id: string) => state.graph?.nodes[id]?.optional === true;
  const statuses = [...state.nodes].map(([id, n]) => (n.status === "failed" && optional(id) ? "succeeded" : n.status));
  const graph = state.graph;
  const hostReady = [...state.nodes].some(
    ([id, ns]) => ns.status === "ready" && graph && routeOf(graph, graph.nodes[id]!).kind === "lead",
  );
  if (hostReady) return "agent";
  // 자동 재시도 중인 노드는 알리지 않는다.
  const repeat = (i: number): boolean => {
    const e = events[i]!;
    if (e.type !== "finish") return false;
    for (let j = i - 1; j >= first; j--) {
      const p = events[j]!;
      if (p.type === "finish" && p.id === e.id) return p.status === "failed" && p.outputHash === e.outputHash && p.summary === e.summary;
    }
    return false;
  };
  const freshFailure = newEvents.some(
    (e, k) => e.type === "finish" && e.status === "failed" && state.nodes.get(e.id)?.status === "failed" && !optional(e.id) && !repeat(start + k),
  );
  if (freshFailure) {
    return "failed";
  }
  if (newEvents.some((e) => e.type === "budget")) return "budget";
  if (statuses.length > 0 && statuses.every((s) => s === "succeeded" || s === "cached" || s === "skipped")) return "done";
  if (idle) return "idle";
  return null;
}

export function statusJson(state: GraphState) {
  return {
    nodes: Object.fromEntries(
      [...state.nodes].map(([id, ns]) => {
        const spec = state.graph?.nodes[id];
        // 에이전트 노드는 누가 처리하는지도 싣는다: 패널이 "your turn"을 리드 노드에만 쓰게 (core의 routeOf 그대로).
        const route = spec && spec.agent !== undefined ? routeOf(state.graph!, spec) : undefined;
        return [
          id,
          {
            status: ns.status,
            exitCode: ns.exitCode,
            summary: ns.summary,
            ...(route ? { route, owner: ownerLabel(route) } : {}),
            ...(ns.status === "claimed" && ns.claimedBy ? { claimedBy: ns.claimedBy } : {}),
          },
        ];
      }),
    ),
  };
}

export function renderStatus(state: GraphState, events?: TimedEvent[]): string {
  if (!state.graph) return "no graph";
  const budget = state.graph.budget && events ? budgetLine(state, events) : "";
  const counts = new Map<string, number>();
  for (const ns of state.nodes.values()) counts.set(ns.status, (counts.get(ns.status) ?? 0) + 1);
  const cost = [...state.nodes.values()].reduce((sum, ns) => sum + (ns.totalCostUsd ?? 0), 0);
  const header = `${state.nodes.size} nodes: ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ")}${cost > 0 ? ` · agent cost $${cost.toFixed(2)}` : ""}`;
  const width = Math.max(...[...state.nodes.keys()].map((id) => id.length));
  const rows = [...state.nodes].map(([id, ns]) => {
    const node = state.graph!.nodes[id]!;
    let detail = "";
    if (ns.status === "blocked") detail = `needs ${(node.needs ?? []).join(", ")}`;
    else if (ns.status === "ready" || ns.status === "claimed") {
      // 맡은 쪽이 있으면 그 이름, 아니면 누구 몫인지 (core의 routeOf: 지도·패널과 같은 판정)
      const who = ns.status === "claimed" && ns.claimedBy ? `${ns.claimedBy}: ` : node.agent !== undefined ? `${ownerLabel(routeOf(state.graph!, node))}: ` : "";
      detail = `${who}${oneLine(node.agent ?? "")}`;
    }
    else if (ns.status === "running" && ns.startedAt) detail = `${Math.round((Date.now() - Date.parse(ns.startedAt)) / 1000)}s${node.timeout ? ` (timeout ${node.timeout}s)` : ""}`;
    else if (ns.status === "failed" && ns.summary) {
      const [first = "", ...more] = ns.summary.split("\n");
      const extra = more.slice(0, 6).map((l) => `      ${oneLine(l, 200)}`);
      return [`${MARK[ns.status]} ${id.padEnd(width)}  ${ns.status.padEnd(9)} ${oneLine(first)}`, ...extra].join("\n");
    }
    else if (ns.summary) detail = lastLine(ns.summary);
    const spent = (ns.attempts ?? 0) > 1 || ns.totalCostUsd ? ` (${ns.attempts ?? 1} tries${ns.totalCostUsd ? `, $${ns.totalCostUsd.toFixed(2)}` : ""})` : "";
    return `${MARK[ns.status]} ${id.padEnd(width)}  ${ns.status.padEnd(9)} ${detail}${spent}`.trimEnd();
  });
  return [header, ...(budget ? [budget] : []), ...rows].join("\n");
}

/** budget이 있으면 쓴 만큼과 한도. 닿았으면 그렇다고. */
export function budgetLine(state: GraphState, events: TimedEvent[]): string {
  const use = budgetUse(events);
  const over = overBudget(state.graph?.budget, use);
  const waiting = [...state.nodes.values()].some((ns) => ns.status === "pending");
  return `budget: ${describeBudget(state.graph?.budget, use)}${over ? (waiting ? ` (reached: new agent runs are on hold; raise it with ${mshCommand("budget")})` : " (reached)") : ""}`;
}

/**
 * 마무리 명령. token은 그 배정을 받은 쪽(task.claim)에게만 나온다.
 * token이 없다고 --takeover로 바꿔 주지 않는다: takeover는 쥔 쪽 배정을 끝내는 별개의 결정이라 따로 표시한다.
 */
export function finishCommands(task: Pick<AgentTask, "id" | "claim" | "result">): { done: string; fail: string } | null {
  if (!task.claim) return null;
  return {
    done: mshCommand(`done ${task.id} --claim ${task.claim} --summary "..."${task.result ? " --result-file result.json" : ""}`),
    fail: mshCommand(`fail ${task.id} --claim ${task.claim} --reason "..."`),
  };
}

/** status: 노드의 지금 배정 상태. token이 없는 쪽에게 보여 줄 안내에 쓴다. */
export function renderTask(task: AgentTask, status?: { status: NodeStatus; claimedBy?: string }): string {
  const lines = [`node: ${task.id}`, `instruction: ${task.instruction}`];
  if (task.team) lines.push(`team: ${task.team}${task.role ? ` (role ${task.role})` : ""}${task.owns?.length ? `, owns ${task.owns.join(" ")}` : ""}`);
  if (task.note) lines.push(`feedback on a previous attempt: ${task.note}`);
  if (task.upstream.length > 0) {
    lines.push("upstream:");
    for (const u of task.upstream) {
      lines.push(`  ${u.id} (${u.status}):`, ...u.summary.split("\n").map((l) => `    ${l}`));
      if (u.result !== undefined) lines.push(`    result: ${JSON.stringify(u.result)}`);
      if (u.log) lines.push(`    full output: ${u.log}`);
    }
  }
  if (task.result) lines.push(`result to hand over (JSON): ${task.result}`);
  // 받은 배정의 token이 든 명령 그대로 (다른 사람에게 넘어간 뒤 늦게 불러도 그 배정을 건드리지 못한다).
  const cmd = finishCommands(task);
  if (cmd) {
    lines.push(`when finished: ${cmd.done}${task.result ? "  (or --result '<json>')" : ""}`, `if you cannot finish it: ${cmd.fail}`);
  } else if (status) {
    const holder = status.status === "claimed" ? `held by ${status.claimedBy ?? "the lead"}` : status.status;
    lines.push(`assignment: ${holder}; you do not hold it, so there is no finish command for you.`);
    if (["ready", "failed", "claimed"].includes(status.status)) {
      lines.push(
        `lead only, to finish it yourself instead: ${mshCommand(`done ${task.id} --takeover --summary "..."`)}` +
          (status.status === "claimed" && status.claimedBy ? ` (ends ${status.claimedBy}'s assignment; their worktree changes are NOT applied)` : ""),
      );
    }
  }
  return lines.join("\n");
}

const oneLine = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 3)}...` : s).replace(/\s+/g, " ").trim();
const lastLine = (s: string) => oneLine(s.split("\n").at(-1) ?? "");

export function renderMermaid(state: GraphState): string {
  if (!state.graph) return "flowchart TD";
  const safe = (id: string) => `n_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const lines = ["flowchart TD"];
  for (const [id, node] of Object.entries(state.graph.nodes)) {
    const status = state.nodes.get(id)?.status ?? "pending";
    const label = `${id}<br/>${node.agent !== undefined ? "agent" : "run"} · ${status}`;
    lines.push(`  ${safe(id)}${node.agent !== undefined ? `{{"${label}"}}` : `["${label}"]`}:::${status}`);
  }
  for (const [id, node] of Object.entries(state.graph.nodes)) {
    for (const dep of node.needs ?? []) lines.push(`  ${safe(dep)} --> ${safe(id)}`);
  }
  lines.push(
    "  classDef succeeded fill:#d4f7dc,stroke:#2b8a3e",
    "  classDef cached fill:#e7f5ff,stroke:#1971c2",
    "  classDef failed fill:#ffe3e3,stroke:#c92a2a",
    "  classDef blocked fill:#f1f3f5,stroke:#868e96,stroke-dasharray:4",
    "  classDef running fill:#fff3bf,stroke:#e67700",
    "  classDef ready fill:#f3d9fa,stroke:#9c36b5",
    "  classDef claimed fill:#f3d9fa,stroke:#9c36b5",
    "  classDef pending fill:#fff,stroke:#adb5bd",
  );
  return lines.join("\n");
}
