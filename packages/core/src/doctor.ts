import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { planWarnings } from "./graph.js";
import { outputsLeft } from "./cache-reuse.js";
import { handEdits } from "./hand-edits.js";
import { inputPaths, outputsHash } from "./hash.js";
import { deriveState } from "./state.js";
import type { Store } from "./store.js";

// NUL로 구분해야 공백·개행이 든 이름을 손실하지 않는다. 프로젝트 밖 파일과 mshr 기록은 제외한다.
function changedPaths(root: string): string[] | null {
  const paths = new Set<string>();
  for (const args of [
    ["diff", "--cached", "--name-only", "--relative", "--no-renames"],
    ["ls-files", "--modified", "--others", "--exclude-standard"],
  ]) {
    const git = spawnSync("git", ["--no-optional-locks", ...args, "-z", "--", ".", ":(exclude).mshr"], {
      cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
    if (git.status !== 0) return null;
    for (const file of git.stdout.split("\0")) if (file) paths.add(file);
  }
  return [...paths].sort();
}

/** 현재 그래프 전체의 입력 범위를 진단한다. 캐시 적중 여부는 개별 노드의 why가 판단한다. */
export function diagnoseGraph(store: Store) {
  const state = deriveState(store.events());
  const graph = state.graph;
  if (!graph) return null;
  const changed = changedPaths(store.root);
  const uncovered: string[] = [];
  const removed: string[] = [];
  const covered = new Set<string>();
  const warnings: { code: string; node?: string; message: string }[] =
    planWarnings(graph).map(w => ({ code: "plan", ...w }));
  const matched = new Map<string, number>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (node.inputs?.length) {
      const key = JSON.stringify(node.inputs);
      if (!matched.has(key)) {
        const files = inputPaths(store.root, node.inputs);
        matched.set(key, files.length);
        for (const file of files) covered.add(file);
      }
      if (!matched.get(key)) warnings.push({ code: "empty-inputs", node: id, message: "no files match the declared inputs" });
    }
    if (node.reviewOf && !graph.nodes[node.reviewOf]?.outputs && !node.inputs?.length) {
      warnings.push({ code: "review-scope", node: id,
        message: `no explicit review inputs or outputs from ${node.reviewOf}; declare artifacts outside the Git change set` });
    }
    const ns = state.nodes.get(id);
    if (node.outputs && ns && (ns.status === "succeeded" || ns.status === "cached")) {
      const left = outputsLeft(store, state, id);
      const actual = outputsHash(left);
      const made = ns.key ? store.cacheGet(ns.key) : null;
      const edits = made && handEdits(store, id, node, ns.key!, made, left);
      // 이미 받아들인 수정은 달라진 것이 아니다.
      const drifted = made?.outputs !== undefined && made.outputs !== actual && edits?.outputHash !== ns.outputHash;
      if (!actual || drifted) {
        const message = !actual ? "declared outputs are missing" : edits ? "declared outputs were edited since success; the next run keeps the edits" : "declared outputs changed since success";
        warnings.push({ code: "output-drift", node: id, message });
      }
    }
  }
  for (const file of changed ?? []) {
    // 삭제된 파일은 현재 glob으로 판정할 수 없다. 누락으로 오인하지 않게 별도 표시한다.
    if (!existsSync(join(store.root, file))) removed.push(file);
    else if (!covered.has(file)) uncovered.push(file);
  }
  return {
    root: store.root, graph: store.graph ?? "main", planId: state.planId, rev: state.rev,
    git: changed === null ? "unavailable" : "available", changed: changed?.length ?? null,
    uncovered, removed, warnings,
  };
}

export type DoctorReport = NonNullable<ReturnType<typeof diagnoseGraph>>;
