import { mshCommand } from "./commands.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approvalBasis } from "./approval.js";
import { cacheLookup } from "./cache-reuse.js";
import { editedSince } from "./hand-edits.js";
import type { KeyMaterial } from "./hash.js";
import { nodeKind } from "./graph.js";
import { resolveNodeRunner } from "./runners.js";
import { skipReason, whenSkipReason } from "./reshape.js";
import type { GraphState } from "./state.js";
import { isDepSatisfied } from "./node-state.js";
import { skillRefs, type SkillRef } from "./skills.js";
import type { Store } from "./store.js";
import type { NodeSpec } from "./types.js";

/**
 * 노드가 왜 돌았는지(또는 왜 캐시로 넘어갔는지)를 남겨 두고 msh why로 보여 준다.
 * 판단하는 순간에 이유를 적어 두는 것이 나중에 되짚는 것보다 정확하다 (그 사이 파일이 또 바뀔 수 있다).
 */
export type KeyDecision = "ran" | "cached" | "handed-over" | "asked";

export const APPROVAL_KEPT = "the user already approved it, and nothing before it has run again since";

export interface KeyRecord {
  key: string;
  material: KeyMaterial;
  decision: KeyDecision;
  reasons: string[];
  /** 지난번에 끝낸 뒤 고쳐진 산출물. 다시 돌 때 이 내용을 지키라고 에이전트에게 알린다. */
  edited?: string[];
  at: string;
}

const recordPath = (store: Store, id: string) => join(store.runDir(id), "key.json");

export function readKeyRecord(store: Store, id: string): KeyRecord | null {
  const p = recordPath(store, id);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as KeyRecord;
  } catch {
    return null;
  }
}

/** key로 내놓은 노드가 쓰는 스킬: 내놓을 때 적은 내용 그대로다. 그 기록이 아직 없으면 지금 있는 것. */
export function skillsAt(store: Store, id: string, node: NodeSpec, key: string | undefined): SkillRef[] {
  if (!node.skills?.length) return [];
  const record = readKeyRecord(store, id);
  return (record && record.key === key && record.material.skills) || skillRefs(store, node);
}

/** 이제 다시 돌릴 노드에게 알릴, 고쳐진 산출물. 지난 시도가 끝나지 못했으면 그 시도에게 알린 것을 다시 알린다. */
export function editsToTell(store: Store, id: string, node: NodeSpec): string[] {
  return editedSince(store, id, node) ?? readKeyRecord(store, id)?.edited ?? [];
}

/** key로 내놓은 노드에게 알릴, 고쳐진 산출물. */
export function editsAt(store: Store, id: string, node: NodeSpec, key: string | undefined): string[] {
  const record = readKeyRecord(store, id);
  return record && record.key === key ? record.edited ?? [] : editedSince(store, id, node) ?? [];
}

export function writeKeyRecord(store: Store, id: string, rec: Omit<KeyRecord, "at">): void {
  writeFileSync(recordPath(store, id), JSON.stringify({ ...rec, at: new Date().toISOString() }) + "\n");
}

const MAX_FILES = 8;

/** 파일 목록을 앞의 몇 개만 보여 준다. */
export function listFiles(files: string[]): string {
  return `${files.slice(0, MAX_FILES).join(", ")}${files.length > MAX_FILES ? ` and ${files.length - MAX_FILES} more` : ""}`;
}

/** 고친 산출물을 그대로 두고 결과를 쓰는 이유. */
export function keptEdits(id: string, node: NodeSpec, files: string[]): string {
  return `its files were edited after it finished (${listFiles(files.length ? files : node.outputs ?? [])}), and the edits are kept (to have the agent write them again: ${mshCommand("rerun")} ${id})`;
}

/** 두 키 재료의 차이를 사람이 읽을 문장으로. */
export function diffMaterial(before: KeyMaterial, after: KeyMaterial): string[] {
  const out: string[] = [];
  if (before.v !== after.v) out.push("the cache key format changed");
  if (before.id !== after.id) out.push("the node id changed");
  if (before.questionId !== after.questionId) out.push("a new question was asked");
  if (before.report !== after.report) out.push("the report pattern changed");
  if (before.fingerprint !== after.fingerprint) out.push("the output fingerprint changed");
  if (before.reviewTarget !== after.reviewTarget) out.push("the Git review target changed");
  if (before.runEnv !== after.runEnv) out.push("the command environment changed");
  if (before.run !== after.run) out.push("the command changed");
  if (before.approve !== after.approve) out.push("the question changed");
  if (before.agent !== after.agent) out.push("the instruction changed");
  if (before.result !== after.result || before.planner !== after.planner) out.push("the required JSON result changed");
  if (before.cwd !== after.cwd) out.push("cwd changed");
  if (before.runner !== after.runner) out.push("the runner command changed");
  if (JSON.stringify(before.env) !== JSON.stringify(after.env)) out.push("env changed");
  const be = new Map(before.envInputs);
  const ae = new Map(after.envInputs);
  const vars = [...new Set([...be.keys(), ...ae.keys()])].filter((name) => be.get(name) !== ae.get(name));
  if (vars.length > 0) out.push(`environment variables changed: ${vars.join(", ")}`);
  if (JSON.stringify(before.outputs ?? null) !== JSON.stringify(after.outputs ?? null)) out.push("declared outputs changed");
  if ((before.model ?? null) !== (after.model ?? null)) out.push(`model changed (${before.model ?? "default"} -> ${after.model ?? "default"})`);
  if (JSON.stringify(before.modelEnv) !== JSON.stringify(after.modelEnv)) out.push("runner model settings changed");
  const bs = new Map(before.skills);
  const as = new Map(after.skills);
  const skills = [...new Set([...bs.keys(), ...as.keys()])].filter((name) => bs.get(name) !== as.get(name));
  if (skills.length > 0) out.push(`skills changed: ${skills.join(", ")}`);
  const b = new Map(before.deps);
  const a = new Map(after.deps);
  for (const [dep, h] of a) {
    if (!b.has(dep)) out.push(`now waits for ${dep}`);
    else if (b.get(dep) !== h) out.push(h === "" ? `${dep} has not finished` : `${dep}'s output changed`);
  }
  for (const dep of b.keys()) if (!a.has(dep)) out.push(`no longer waits for ${dep}`);
  const bi = new Map(before.inputs);
  const ai = new Map(after.inputs);
  const files: string[] = [];
  for (const [f, h] of ai) {
    if (!bi.has(f)) files.push(`${f} (added)`);
    else if (bi.get(f) !== h) files.push(`${f} (modified)`);
  }
  for (const f of bi.keys()) if (!ai.has(f)) files.push(`${f} (removed)`);
  if (files.length > 0) {
    out.push(`inputs changed: ${listFiles(files)}`);
  }
  return out;
}

/** 캐시를 못 쓴 이유 (엔진이 실행을 정할 때). */
export function missReasons(opts: {
  previous: KeyRecord | null;
  material: KeyMaterial;
  key: string;
  forced: boolean;
  cacheable: boolean;
  reuseIssue?: string;
}): string[] {
  if (opts.forced) return ["msh rerun (or an automatic retry or send-back) asked for a fresh run"];
  if (opts.reuseIssue) return [opts.reuseIssue];
  if (!opts.cacheable) return ["it declares no inputs, so msh cannot tell what changed and always runs it (add inputs to cache it)"];
  const prev = opts.previous;
  if (!prev) return ["first run: nothing cached for it yet"];
  if (prev.key === opts.key) return ["nothing it depends on changed, but there is no successful result to reuse (failed or stopped runs, and runs whose inputs changed while they ran, are not cached)"];
  const diff = diffMaterial(prev.material, opts.material);
  return diff.length > 0 ? diff : ["its cache key changed"];
}

export interface Explanation {
  id: string;
  status: string;
  last: KeyRecord | null;
  /** 지금 다시 평가하면 캐시를 쓸지, 건너뛸지, 아니면 무엇 때문에 다시 도는지. */
  now: { upToDate: boolean; skipped?: boolean; /** 돌지는 않지만 고친 산출물을 새 결과로 낸다: 아래 노드가 다시 돈다. */ passesEdits?: boolean; reasons: string[]; waitingFor: string[] };
}

/** msh why: 마지막 판단의 이유와, 지금 다시 돌리면 어떻게 될지. */
export function explainNode(store: Store, state: GraphState, id: string, memo = new Map<string, Explanation>()): Explanation {
  const seen = memo.get(id);
  if (seen) return seen;
  const graph = state.graph;
  const node = graph?.nodes[id];
  if (!graph || !node) throw new Error(`unknown node: ${id}`);
  const ns = state.nodes.get(id);
  const last = readKeyRecord(store, id);
  // 실행 판단(launchable)과 같은 규칙: optional 노드의 실패는 기다리지 않는다.
  const waitingFor = (node.needs ?? []).filter((d) => !isDepSatisfied(graph, state.nodes, d));
  const mayRun = (d: string) => {
    const dep = explainNode(store, state, d, memo).now;
    return !dep.upToDate && !dep.skipped;
  };
  const skipWhy = waitingFor.length === 0 ? skipReason(state, id) : null;
  const whenWhy = waitingFor.length === 0 ? whenSkipReason(state, id) : null;
  const reasons: string[] = [];
  let upToDate = false;
  let skipped = false;
  let passesEdits = false;
  const edited = (node.needs ?? []).filter((d) => explainNode(store, state, d, memo).now.passesEdits);
  const editedWhy = edited.map((d) => `${d}'s files were edited after it finished`);
  if (waitingFor.length > 0) reasons.push(`waits for ${waitingFor.join(", ")}`);
  else if (skipWhy) {
    if (whenWhy) {
      reasons.push(whenWhy);
      if (mayRun(node.when!.from)) {
        reasons.push(`${node.when!.from} will run again first; this node runs only if its condition becomes true`);
      } else {
        skipped = true;
      }
    } else {
      const upstream = (node.needs ?? []).filter(mayRun);
      reasons.push(skipWhy);
      if (upstream.length > 0) {
        reasons.push(`${upstream.join(", ")} will run again first; this node runs only if an upstream runs`);
      } else {
        skipped = true;
      }
    }
  } else if (nodeKind(node) === "approval") {
    const ask = state.asks.get(id);
    const upstream = (node.needs ?? []).filter(mayRun);
    if (upstream.length > 0) reasons.push(`${upstream.join(", ")} will run again first; the user is then asked again`);
    else if (edited.length > 0) reasons.push(...editedWhy);
    else if (ask?.answer && approvalBasis(store.root, state, id).key === ask.key) upToDate = true;
    else reasons.push("the user has not approved its current state");
  } else {
    const lookup = cacheLookup(store, state, id, resolveNodeRunner(graph, node));
    if (lookup.hit) {
      // 위쪽이 다시 돌면 그 출력에 따라 이 노드도 다시 돌 수 있다.
      const upstream = (node.needs ?? []).filter(mayRun);
      if (upstream.length > 0) reasons.push(`${upstream.join(", ")} will run again first; this node reruns only if ${upstream.length > 1 ? "their outputs change" : "its output changes"}`);
      else if (edited.length > 0) reasons.push(...editedWhy);
      else upToDate = true;
      if (lookup.edits) {
        if (upToDate) reasons.push(keptEdits(id, node, lookup.edits.files));
        passesEdits = lookup.hit.outputHash !== ns?.outputHash;
      }
    } else {
      reasons.push(...missReasons({ previous: last, ...lookup }));
    }
  }
  const e = { id, status: ns?.status ?? "pending", last, now: { upToDate, ...(skipped ? { skipped: true } : {}), ...(passesEdits ? { passesEdits: true } : {}), reasons, waitingFor } };
  memo.set(id, e);
  return e;
}

export function renderExplanation(e: Explanation): string {
  const lines = [`${e.id}: ${e.status}`];
  if (e.last) {
    const what = e.last.decision === "cached" ? "used the cache" : e.last.decision === "ran" ? "ran" : e.last.decision === "asked" ? "asked the user" : "was handed to an agent";
    lines.push(`last time (${e.last.at}) it ${what}${e.last.reasons.length > 0 ? " because:" : "."}`);
    for (const r of e.last.reasons) lines.push(`  - ${r}`);
  } else lines.push("it has not been evaluated yet.");
  if (e.now.upToDate) {
    lines.push(`now: up to date; the next ${mshCommand("run")} ${e.last?.decision === "asked" ? "keeps the approval" : "will use the cache"}.`);
    for (const r of e.now.reasons) lines.push(`  - ${r}`);
  } else if (e.now.skipped) {
    lines.push(`now: skipped; the next ${mshCommand("run")} will skip it because:`);
    for (const r of e.now.reasons) lines.push(`  - ${r}`);
  } else {
    const maybe = e.now.reasons.some((r) => r.includes("will run again first"));
    lines.push(e.now.waitingFor.length > 0 ? "now: not ready yet:" : maybe ? "now: it may run again:" : `now: the next ${mshCommand("run")} will run it again because:`);
    for (const r of e.now.reasons) lines.push(`  - ${r}`);
  }
  return lines.join("\n");
}
