import { inHeadlessRun } from "./input.js";
import { ancestors, budgetUse, describeBudget, editedNote, finishCommands, headlineOf, holderOf, isDepSatisfied, isRequiredFailure, LEAD, listFiles, USER, leadMessages, mshCommand, waitsOn, type Inbox, type InboxItem, type LeadMessage, nodeKind, overBudget, ownerLabel, pendingApprovals, routeOf, skillLines, stopEarlierWorker, stoppedByUser, type AgentTask, type GraphState, type NodeState, type NodeStatus, type PendingApproval, type Store, type TimedEvent, type UserReplyNews } from "@mshr/core";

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

export function statusJson(state: GraphState) {
  const approvals = pendingApprovals(state);
  const questions = leadMessages(state);
  return {
    planId: state.planId,
    ...(state.stopped ? { stopped: true } : {}),
    ...(state.failedReshapes.size > 0 ? { failedReshapes: Object.fromEntries(state.failedReshapes) } : {}),
    // 사용자에게 물을 것과, 답을 기록할 명령.
    ...(approvals.length ? { approvals } : {}),
    // 에이전트가 리드에게 물은 것과, 답을 기록할 명령.
    ...(questions.length ? { questions } : {}),
    nodes: Object.fromEntries(
      [...state.nodes].map(([id, ns]) => {
        const spec = state.graph?.nodes[id];
        // 에이전트 노드는 누가 처리하는지도 싣는다: core의 routeOf 그대로.
        const route = spec && nodeKind(spec) !== "run" ? routeOf(state.graph!, spec) : undefined;
        return [
          id,
          {
            ...(spec?.title ? { title: spec.title } : {}),
            status: ns.status,
            exitCode: ns.exitCode,
            summary: ns.summary,
            ...(ns.stoppedBy ? { stoppedBy: ns.stoppedBy, note: stoppedByUser(id, state.strayWorkers.get(id)) } : {}),
            ...(route ? { route, owner: ownerLabel(route) } : {}),
            ...(ns.status === "claimed" && ns.claimedBy ? { claimedBy: ns.claimedBy } : {}),
            ...(ns.status === "claimed" && ns.claimClient ? { client: ns.claimClient } : {}),
            ...(ns.status === "claimed" && ns.claimStartedAs ? { startedAs: ns.claimStartedAs } : {}),
            ...(ns.status === "claimed" && ns.claimedAt ? { claimedAt: ns.claimedAt } : {}),
          },
        ];
      }),
    ),
  };
}

/** 쥔 지 1분이 넘은 배정의 시간. 끝나지 않는 배정이 상태 표에서 보이게 한다. */
function heldFor(ns: NodeState): string {
  const min = ns.claimedAt ? Math.floor((Date.now() - Date.parse(ns.claimedAt)) / 60_000) : 0;
  return min >= 1 ? ` (${min}m)` : "";
}

/** 실패 이유는 문장 뒤쪽에 있을 때가 많아 다른 상태의 한 줄 요약보다 길게 보인다. */
const FAILURE_WIDTH = 200;

export function renderStatus(state: GraphState, events?: TimedEvent[], graph?: string): string {
  if (!state.graph) return "no graph";
  const budget = state.graph.budget && events ? budgetLine(state, events, graph) : "";
  const counts = new Map<string, number>();
  for (const ns of state.nodes.values()) counts.set(ns.status, (counts.get(ns.status) ?? 0) + 1);
  const cost = [...state.nodes.values()].reduce((sum, ns) => sum + (ns.totalCostUsd ?? 0), 0);
  const header = `${state.nodes.size} node${state.nodes.size === 1 ? "" : "s"}: ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ")}${cost > 0 ? ` · agent cost $${cost.toFixed(2)}` : ""}`;
  const width = Math.max(...[...state.nodes.keys()].map((id) => id.length));
  const asking = (id: string): string => {
    const on = state.messages.filter((m) => m.open && m.from === id).map(waitsOn);
    return on.length ? `waiting for an answer from ${[...new Set(on)].map((w) => (w === "lead" || w === "user" ? `the ${w}` : w)).join(", ")}` : "";
  };
  const rows = [...state.nodes].map(([id, ns]) => {
    const node = state.graph!.nodes[id]!;
    // id는 명령에 넣는 이름이라 늘 첫 칸에 두고, 사람이 읽는 title은 상태 뒤에 붙인다.
    const title = node.title ? oneLine(node.title) : "";
    const label = (text: string) => [title, text].filter(Boolean).join(" · ");
    let detail = "";
    if (ns.status === "blocked") {
      // 승인을 묻기 전에 앞의 검사만 다시 해서 실패하면, 바로 앞 노드는 끝난 채로 막힌다.
      const needs = node.needs ?? [];
      const failed = needs.every((dep) => isDepSatisfied(state.graph!, state.nodes, dep)) ? [...ancestors(state.graph!, id)].filter((dep) => isRequiredFailure(state.graph, state.nodes, dep)) : [];
      detail = failed.length ? `${failed.join(", ")} failed` : `needs ${needs.join(", ")}`;
    }
    else if (ns.status === "ready" || ns.status === "claimed") {
      // 맡은 쪽이 있으면 그 이름, 아니면 누구 몫인지 (core의 routeOf: 지도와 같은 판정)
      let who = holderOf(ns) ? `${holderOf(ns)}${ns.claimStartedAs ? ` started for ${ns.claimStartedAs}` : ""}${heldFor(ns)}` : nodeKind(node) !== "run" ? ownerLabel(routeOf(state.graph!, node)) : "";
      // 지시문이나 물음은 title이 없을 때만 이름을 대신한다.
      if (asking(id)) who += `${who ? ", " : ""}${asking(id)}`;
      detail = [who, title ? "" : oneLine(node.approve ?? node.agent ?? "")].filter(Boolean).join(": ");
    }
    else if (ns.status === "running" && ns.startedAt) detail = `${Math.round((Date.now() - Date.parse(ns.startedAt)) / 1000)}s${node.timeout ? ` (timeout ${node.timeout}s)` : ""}${asking(id) ? `, ${asking(id)}` : ""}`;
    else if (ns.status === "pending") detail = asking(id);
    else if (ns.status === "failed" && ns.summary) {
      const [first = "", ...more] = ns.summary.split("\n");
      const extra = more.slice(0, 6).map((l) => `      ${oneLine(l, FAILURE_WIDTH)}`);
      const told = ns.stoppedBy ? [`      ${stoppedByUser(id, state.strayWorkers.get(id))}`] : [];
      return [`${MARK[ns.status]} ${id.padEnd(width)}  ${ns.status.padEnd(9)} ${label(oneLine(first, FAILURE_WIDTH))}`, ...extra, ...told].join("\n");
    }
    else if (ns.summary) detail = oneLine(headlineOf(nodeKind(node), ns.summary) ?? ns.summary);
    const spent = (ns.attempts ?? 0) > 1 || ns.totalCostUsd ? ` (${ns.attempts ?? 1} tries${ns.totalCostUsd ? `, $${ns.totalCostUsd.toFixed(2)}` : ""})` : "";
    return `${MARK[ns.status]} ${id.padEnd(width)}  ${ns.status.padEnd(9)} ${label(detail)}${spent}`.trimEnd();
  });
  const reshapeFailures = [...state.failedReshapes].map(([key, reason]) => `✗ reshape [${key}]: ${oneLine(reason, 200)}`);
  const stopped = state.stopped ? [`stopped: nothing new starts until ${mshCommand("run", graph)}`] : [];
  return [header, ...stopped, ...(budget ? [budget] : []), ...rows, ...reshapeFailures, ...pendingApprovals(state, graph).flatMap(renderApproval), ...leadMessages(state, Infinity, graph).flatMap(renderLeadMessage)].join("\n");
}

/** 에이전트가 리드에게 한 말. */
export function renderLeadMessage(m: LeadMessage): string[] {
  if (m.missedBy) return [`${m.missedBy.join(", ")} ended without reading this message from ${m.from === "lead" ? "you" : m.from} (${m.id}): ${m.text}`];
  if (!m.question) return [`message from ${m.from} (${m.id}): ${m.text}`];
  const why = m.user ? "ask the user this, then pass on what they answered"
    : `answer it yourself, or ask the user first if it is theirs to decide${m.to ? ` (it was meant for ${m.to}, which nobody is working on now${m.promised ? `. it had said it would answer later: ${oneLine(m.promised)}` : ""})` : ""}`;
  const detail = [
    ...(m.context ? [`  context: ${m.context.split("\n").join("\n    ")}`] : []),
    ...(m.options ?? []).map((o, i) => `  option ${i + 1}${i === m.recommended ? " (recommended)" : ""}: ${o}`),
  ];
  return [`question from ${m.from} (${m.id}): ${m.text}`, ...detail, `  ${why}: ${m.answer}${m.handedBack ? `  (${m.from} is on hold and is handed out again after the answer)` : ""}`];
}

/** 사용자가 지도 화면에서 직접 한 답. 리드는 사용자에게 다시 묻지 않는다. */
export function renderUserReply(r: UserReplyNews): string {
  if (r.choice !== undefined) return `the user approved ${r.node} on the run map and picked ${JSON.stringify(r.choice)}: ${r.text}`;
  if (r.kind !== "answer") return `the user ${r.kind === "approve" ? "approved" : "rejected"} ${r.node} on the run map: ${r.text}`;
  return `the user answered ${r.node}'s question ${r.message} on the run map: ${r.text}\n  ${r.node} reads it with msh inbox. ${LATE_ANSWER}`;
}

/** 답이 왔을 때 물어본 작업자가 이미 끝나 있을 수 있다. */
export const LATE_ANSWER = "If that worker has already ended, continue it in your client, or put its node back (its releaseCommand) so the next worker gets the answer.";

/**
 * 작업자에게 보여 줄 명령. 작업자의 셸은 다른 폴더나 다른 MSHR_GRAPH에 있을 수 있어 -C와 -g를 박는다.
 * 헤드리스 실행이 -C 없이 불렀으면 환경으로 대상을 받은 것이므로, 프롬프트의 명령과 같은 모양(러너가 허용한 앞부분)으로 보인다.
 */
export const workerCommand = (store: Store, args: string) =>
  inHeadlessRun(store) && process.env.MSHR_ROOT ? mshCommand(args, "") : mshCommand(args, store.graph ?? "main", store.root);

/** 이 작업자가 답할 질문 하나. claim: 답 명령에 넣을 배정. */
export function renderQuestion(store: Store, m: InboxItem, claim: string): string[] {
  const answer = (rest: string) => workerCommand(store, `answer ${m.id} "..." ${rest}--claim ${claim}`);
  return [
    `question from ${m.from} (${m.id}):`,
    m.text,
    ...(m.promised !== undefined
      ? [`  you said you would answer later: ${m.promised}`, `  it is still waiting. once you know: ${answer("")}`]
      : [`  it is waiting for you: ${answer("")}`, `  if you cannot answer yet, say what it depends on: ${answer("--later ")}`]),
  ];
}

function renderReply(store: Store, m: InboxItem, claim: string): string[] {
  if (m.kind === "later") return [`${m.from} cannot answer your question "${oneLine(m.asked ?? "")}" (${m.id}) yet:`, m.text, `  the question stays open: you get the answer, and if ${m.from} ends first, the lead is asked instead.`];
  const fromStep = m.from !== LEAD && m.from !== USER;
  return [
    `answer from ${m.from} to your question "${oneLine(m.asked ?? "")}" (${m.id}):`,
    m.text,
    ...(!fromStep ? [] : m.ended
      ? [`  ${m.from} has ended, so nothing more comes from it. if this does not settle your question, ask the lead`]
      : [`  nothing more comes by itself. if this does not settle your question, ask again: ${workerCommand(store, `ask ${m.from} "..." --claim ${claim} --wait`)}`]),
    ...(m.toldMeanwhile ?? []).flatMap((t) => [
      `  while you waited for this, ${t.to} asked you "${oneLine(t.asked)}" and you answered: ${oneLine(t.text)}`,
      `  if you know more now, ${t.to} does not: ${workerCommand(store, `tell ${t.to} "..." --claim ${claim}`)}`,
    ]),
  ];
}

/** 서브에이전트의 msh inbox. claim: 답 명령에 넣을 배정. waited: 새 말을 기다리려고 불렀다. */
export function renderInbox(store: Store, box: Inbox, claim: string, waited = false): string {
  const lines = [...box.items, ...box.unanswered].flatMap((m) =>
    m.kind === "question" ? renderQuestion(store, m, claim) : m.kind === "message" ? [`message from ${m.from} (${m.id}):`, m.text] : renderReply(store, m, claim));
  if (lines.length === 0) lines.push("no new messages");
  if (box.waitingFor.length) lines.push(`still unanswered: ${box.waitingFor.map((w) => `${w.id} (asked ${w.on})`).join(", ")}. wait for it: ${workerCommand(store, `inbox --claim ${claim} --wait`)}`);
  else if (waited && box.items.length === 0) lines.push(`you have no open question, so there is nothing to wait for. if you still need something from another step, ask it: ${workerCommand(store, `ask <step> "..." --claim ${claim} --wait`)}`);
  lines.push(box.working.length ? `being worked on now: ${box.working.map((w) => (w.title ? `${w.id} (${oneLine(w.title)})` : w.id)).join(", ")}` : "no other step is being worked on now");
  return lines.join("\n");
}

/** 사용자에게 물을 말 전체와 답을 기록할 명령. */
export function renderApproval(a: PendingApproval): string[] {
  return [
    `waiting for the user (${a.id}): ${a.question}`,
    ...(a.options ?? []).map((o) => `  option ${JSON.stringify(o.value)}${o.value === a.recommend ? " (recommended)" : ""}${o.text === o.value ? "" : `: ${o.text}`}`),
    ...(a.changed ? [`  changed since the user was last asked: ${listFiles(a.changed)}`] : []),
    ...(a.during ? [`  they changed while ${listFiles(a.during)} ran, and msh can't tell whether that step or someone else changed them. If the user approves, finished steps are not repeated. Files that a step is meant to change belong in its outputs; msh doesn't ask about those`] : []),
    ...(a.unchecked ? [`  not checked as they are now, because they kept changing during the checks: ${listFiles(a.unchecked)}`] : []),
    `  ask the user${a.options ? " to pick one" : ""}, then record what they answered. approved: ${a.approve}`,
    `  not approved: ${a.reject}`,
  ];
}

/** budget이 있으면 쓴 만큼과 한도. 닿았으면 그렇다고. */
export function budgetLine(state: GraphState, events: TimedEvent[], graph?: string): string {
  const use = budgetUse(events);
  const over = overBudget(state.graph?.budget, use);
  const waiting = [...state.nodes.values()].some((ns) => ns.status === "pending");
  return `budget: ${describeBudget(state.graph?.budget, use)}${over ? (waiting ? ` (reached: new agent runs are on hold; raise it with ${mshCommand("budget", graph)})` : " (reached)") : ""}`;
}

/** status: 노드의 지금 배정 상태. token이 없는 쪽에게 보여 줄 안내에 쓴다. */
export function renderTask(task: AgentTask, status?: { status: NodeStatus; claimedBy?: string }): string {
  const lines = [`node: ${task.id}`, ...(task.title ? [`title: ${oneLine(task.title)}`] : []), ...(task.planId ? [`plan: ${task.planId}`] : []), `instruction: ${task.instruction}`];
  if (task.team) lines.push(`team: ${task.team}${task.role ? ` (role ${task.role})` : ""}${task.owns?.length ? `, owns ${task.owns.join(" ")}` : ""}`);
  if (task.earlierWorker) lines.push(`stop first: ${stopEarlierWorker(task.earlierWorker)}`);
  if (task.note) lines.push(`feedback on a previous attempt: ${task.note}`);
  if (task.edited) lines.push(`files edited since this step last finished: ${editedNote(task.edited)}`);
  if (task.messages) lines.push("messages about this step:", ...task.messages.flatMap((m) => m.split("\n").map((l) => `  ${l}`)));
  if (task.skills?.length) lines.push("skills for this step:", ...skillLines(task.skills).map((l) => `  ${l}`));
  if (task.shared) lines.push(`what this project shares: ${task.shared} (${mshCommand("context")} says how to use it)`);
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
    if (task.planId && ["ready", "failed", "claimed"].includes(status.status)) {
      lines.push(
        `lead only, to finish it yourself instead: ${mshCommand(`done ${task.id} --takeover --plan ${task.planId} --summary "..."`)}` +
          (status.status === "claimed" && status.claimedBy ? ` (ends ${status.claimedBy}'s assignment; their worktree changes are NOT applied)` : ""),
      );
    }
  }
  return lines.join("\n");
}

export const oneLine = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 3)}...` : s).replace(/\s+/g, " ").trim();

export function renderMermaid(state: GraphState): string {
  if (!state.graph) return "flowchart TD";
  const safe = (id: string) => `n_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const lines = ["flowchart TD"];
  for (const [id, node] of Object.entries(state.graph.nodes)) {
    const status = state.nodes.get(id)?.status ?? "pending";
    const kind = nodeKind(node);
    const label = `${id}<br/>${kind} · ${status}`;
    const [open, close] = { agent: ["{{", "}}"], approval: ["{", "}"], run: ["[", "]"] }[kind];
    lines.push(`  ${safe(id)}${open}"${label}"${close}:::${status}`);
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
