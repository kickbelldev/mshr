import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import type { GraphState } from "./state.js";
import type { Store } from "./store.js";

/** 팀의 경계: 노드가 일하는 동안 바꾼 파일이 다른 팀의 영역(owns)에 들어가는지 본다. 알리는 말은 members.ts의 orgSignals가 만든다. */
export interface TouchedRecord {
  node: string;
  team: string;
  files: string[];
  outside: { file: string; owner: string }[];
}

function dirtyFiles(root: string): string[] | null {
  try {
    const list = execFileSync("git", ["ls-files", "-m", "-o", "--exclude-standard"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !f.startsWith(".mshr/"));
    return [...new Set(list)];
  } catch {
    return null; // git 저장소가 아니면 감지하지 않는다
  }
}

const mtime = (root: string, f: string): number | undefined => {
  try {
    return statSync(join(root, f)).mtimeMs;
  } catch {
    return undefined;
  }
};

const snapshotPath = (store: Store, id: string) => join(store.runDir(id), "claim-files.json");

/**
 * claim할 때 이미 바뀌어 있던 파일과 그 수정 시각을 적어 둔다. 끝날 때 이것과 비교하면
 * claim 전에 다른 노드가 바꾼 파일을 이 노드의 변경으로 잘못 세지 않는다.
 */
export function snapshotClaim(store: Store, id: string): void {
  const files = dirtyFiles(store.root);
  if (!files) return;
  const snap = Object.fromEntries(files.map((f) => [f, mtime(store.root, f) ?? 0]));
  writeFileSync(snapshotPath(store, id), JSON.stringify(snap));
}

function changedFiles(store: Store, id: string, sinceMs: number): string[] {
  const files = dirtyFiles(store.root);
  if (!files) return [];
  let snap: Record<string, number> | undefined;
  try {
    snap = JSON.parse(readFileSync(snapshotPath(store, id), "utf8")) as Record<string, number>;
  } catch {
    snap = undefined;
  }
  return files.filter((f) => {
    const t = mtime(store.root, f);
    if (t === undefined) return false;
    // 스냅숏이 있으면 그때 없던 파일이나 그 뒤 수정된 파일만. 없으면 claim 시각(1초 여유)으로 짐작한다.
    return snap ? snap[f] !== t : t >= sinceMs - 1000;
  });
}

/**
 * 팀 노드가 끝날 때, claim 이후 바뀐 파일 중 다른 팀 owns에 속하는 것을 찾는다.
 * 같은 시간에 일하던 다른 팀의 자기 영역 변경은 제외한다 (동시 작업을 오탐하지 않게).
 */
export function detectTouched(
  store: Store,
  state: GraphState,
  id: string,
  claimedAt: string,
  /** 정확히 아는 변경 파일 (worktree에서 일한 멤버). 주어지면 추정하지 않는다. */
  known?: string[],
): TouchedRecord | null {
  const graph = state.graph;
  const node = graph?.nodes[id];
  if (!graph || !node?.team || !graph.teams) return null;
  const files = known ?? changedFiles(store, id, Date.parse(claimedAt));
  const owners = Object.entries(graph.teams).map(([name, t]) => ({ name, match: picomatch(t.owns ?? [], { dot: true }) }));
  const activeTeams = new Set<string>();
  for (const [nid, ns] of state.nodes) {
    const other = graph.nodes[nid];
    if (!other?.team || other.team === node.team) continue;
    const overlapped =
      ns.status === "claimed" || ns.status === "running" || (ns.finishedAt !== undefined && ns.finishedAt >= claimedAt);
    if (overlapped) activeTeams.add(other.team);
  }
  const outside: { file: string; owner: string }[] = [];
  for (const file of files) {
    const owner = owners.find((o) => o.match(file))?.name;
    // 추정할 때는 같은 시간에 일하던 팀의 자기 영역 변경일 수 있어 뺀다. 정확히 알면 다 알린다.
    if (owner && owner !== node.team && (known || !activeTeams.has(owner))) outside.push({ file, owner });
  }
  return { node: id, team: node.team, files, outside };
}
