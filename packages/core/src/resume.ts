import { overBudget } from "./budget.js";
import { mshCommand } from "./commands.js";
import { mapSnapshot } from "./map.js";
import { blockingPaths } from "./phase.js";
import { awaitsAnswer } from "./message-log.js";
import { leadMessages } from "./talk.js";
import { hasStarted } from "./state.js";
import type { Store } from "./store.js";
import { runOutcome } from "./wait.js";
import { workerStatus } from "./worker-file.js";

/** 읽기 전용 인수인계. pollWait의 커서·알림, 배정, 워커에 손대지 않는다. */
export function resumeGraph(store: Store) {
  const { events, seen: worker } = store.observe(() => workerStatus(store));
  const snapshot = mapSnapshot(events, store.graph);
  if (!snapshot) return null;
  const { map, state } = snapshot;
  const outcome = runOutcome(state);
  const started = hasStarted(events);
  const reached = map.budget ? overBudget(state.graph?.budget, map.budget.spent) : null;
  const causes = blockingPaths(map.nodes);
  const open = map.nodes.filter(n => n.phase !== "removed" && n.phase !== "done");
  const outstanding = open.map(n => {
    const segment = n.segments.at(-1);
    return {
      id: n.id, ...(n.title ? { title: n.title } : {}), status: n.status, phase: n.phase, owner: n.claimedBy ?? n.owner ?? "msh",
      optional: n.optional, blockedBy: [...(causes.get(n.id) ?? [])],
      attempts: state.nodes.get(n.id)?.attempts ?? 0,
      activeSeconds: segment && segment.end === undefined ? Math.max(0, map.duration - segment.start) : undefined,
    };
  });

  // 실행·배정이 필요한 다음 단계는 제안으로만 남긴다. 이미 맡은 노드는 다시 배정하지 않는다.
  const next: { reason: string; command: string; mutates: boolean }[] = [];
  const suggest = (reason: string, args: string, mutates = false) =>
    next.push({ reason, command: mshCommand(args, store.graph ?? "main", store.root), mutates });
  if (state.failedReshapes.size) suggest("graph edit failed", "status");
  for (const n of outstanding) {
    if (n.phase === "failed" && state.nodes.get(n.id)?.stoppedBy) suggest(`${n.id} was stopped by the user, so leave it unless they ask`, `show ${n.id}`);
    else if (n.phase === "failed" && !n.optional) suggest("inspect failure", `show ${n.id}`);
  }
  if (reached && outcome !== "done") suggest("check headless agent budget", "budget");
  if (outstanding.some(n => n.phase === "member")) suggest("reconcile member availability", "org", true);
  for (const m of leadMessages(state)) suggest(`${m.user ? "ask the user, then answer" : "answer"} ${m.from}'s question: ${m.text}`, `answer ${m.id} "..."`, true);
  if (outstanding.some(n => n.phase === "lead" && !awaitsAnswer(state, n.id))) suggest("claim ready work", "next", true);
  for (const n of outstanding) {
    if (n.phase === "user") suggest("ask the user, then record their answer", `show ${n.id}`);
  }
  if (worker.kind === "free" && !started && state.nodes.size) suggest(state.stopped ? "continue the stopped run" : "start plan", "run", true);
  if (started && worker.kind === "free" && outcome === "incomplete" && !next.length &&
      !outstanding.some(n => n.status === "claimed")) {
    suggest("worker idle, inspect before restarting", "status");
  }
  if (!next.length && outcome === "incomplete") suggest("check current progress", "status");

  return {
    root: store.root, graph: store.graph ?? "main", planId: state.planId, rev: state.rev,
    started, stopped: state.stopped, outcome, worker, duration: map.duration, total: state.nodes.size,
    outstanding, failedEdits: state.failedReshapes.size, lastPatch: map.patches.at(-1),
    budget: state.graph?.budget ? { limit: state.graph.budget, spent: map.budget!.spent, reached } : undefined,
    next,
  };
}

export type ResumeReport = NonNullable<ReturnType<typeof resumeGraph>>;
