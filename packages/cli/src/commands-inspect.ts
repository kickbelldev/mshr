import { describeBudget, diagnoseGraph, mshCommand, resumeGraph, type Store, type DoctorReport, type ResumeReport } from "@mshr/core";
import type { CommandHandler } from "./index.js";
import { UsageError } from "./input.js";
import { oneLine } from "./render.js";

function renderResume(r: ResumeReport): string {
  const lines = [
    `${r.graph} · ${r.outcome} · ${r.total} nodes · ${r.duration.toFixed(1)}s · worker ${r.worker.kind}`,
    `plan ${r.planId} · rev ${r.rev} · ${r.root}`,
  ];
  if ("warning" in r.worker) lines.push(r.worker.warning);
  if (r.lastPatch) lines.push(`last edit at ${r.lastPatch.t.toFixed(1)}s: ${r.lastPatch.ops.join(", ")}`);
  if (r.failedEdits) lines.push(`${r.failedEdits} graph edit(s) failed`);
  if (r.budget) lines.push(`budget: ${describeBudget(r.budget.limit, r.budget.spent)}${r.budget.reached ? " (reached)" : ""}`);
  for (const n of r.outstanding) {
    const cause = n.blockedBy.length ? ` · blocked by ${n.blockedBy.join(", ")}` : "";
    const duration = n.activeSeconds === undefined ? "" : ` · ${n.activeSeconds.toFixed(1)}s`;
    const attempts = n.attempts > 1 ? ` · ${n.attempts} attempts` : "";
    lines.push(`${n.id}  ${n.status}${n.optional ? " (optional)" : ""}${n.title ? ` · ${oneLine(n.title)}` : ""} · ${n.owner}${duration}${attempts}${cause}`);
  }
  for (const action of r.next) lines.push(`${action.reason}${action.mutates ? " (changes state)" : ""}: ${action.command}`);
  return lines.join("\n");
}

function renderDoctor(r: DoctorReport): string {
  const lines = [`${r.graph} · rev ${r.rev} · ${r.root}`];
  if (r.changed === null) lines.push("Git change scan unavailable. Only graph checks ran.");
  else lines.push(`${r.changed} changed paths · ${r.uncovered.length} outside all declared inputs · ${r.removed.length} removed (coverage unknown)`);
  for (const path of r.uncovered) lines.push(`  uncovered: ${JSON.stringify(path)}`);
  for (const path of r.removed) lines.push(`  removed: ${JSON.stringify(path)}`);
  for (const w of r.warnings) lines.push(`${w.node ? "[" + w.node + "] " : ""}${w.message}`);
  return lines.join("\n");
}

function inspect<T>(read: (store: Store) => T | null, render: (report: T) => string): CommandHandler {
  return ({ command, rest, requireStore, out, json }) => {
    if (rest.length) throw new UsageError(`usage: ${mshCommand(command)} [--json]`);
    const report = read(requireStore());
    if (!report) throw new UsageError(`no graph: ${mshCommand("plan")} first`);
    out(json ? "" : render(report), report);
    return 0;
  };
}

export const inspectionCommands = {
  resume: inspect(resumeGraph, renderResume),
  doctor: inspect(diagnoseGraph, renderDoctor),
};
