import type { Holder } from "./agent.js";
import { loadMembers, sharePaths, updateMember } from "./members.js";
import type { GraphState } from "./state.js";
import type { Store } from "./store.js";
import { applyWorktree } from "./worktree.js";

/** 팀 멤버가 쥔 배정. 멤버의 작업 공간 반영과 해제는 이것 하나로만 한다. */
export interface MemberHolder extends Holder {
  /** 멤버 이름. */
  readonly name: string;
}

/**
 * 노드의 지금 배정을 팀 멤버가 쥐고 있으면 그 멤버의 Holder.
 * 노드가 멤버에게 claim된 상태이고(클라이언트 서브에이전트나 리드의 claim이 아니고), 멤버 기록도 바로 그 배정
 * (같은 노드, 같은 claim 토큰)을 가리킬 때만이다. 실패한 노드를 다시 done 하는 경우처럼 노드는 예전에 그 멤버가 맡았지만
 * 멤버는 지금 다른 일을 하는 때에는 없다: 그 멤버의 다른 작업 공간이 반영되거나 멤버가 풀리지 않게.
 *
 * holds()는 부를 때마다 멤버 기록을 다시 읽는다. core가 완료 잠금 안에서 다시 대조한다.
 */
export function memberHolder(store: Store, state: GraphState, id: string, message = `${id}: done`): MemberHolder | undefined {
  const ns = state.nodes.get(id);
  if (!ns || ns.status !== "claimed" || ns.claimOwner === "client" || !ns.claimedBy) return undefined;
  const name = ns.claimedBy;
  const token = ns.claimToken;
  const graph = state.graph;
  const record = () => {
    const m = loadMembers(store)[name];
    // claim이 없는 예전 기록이면 노드만 대조한다
    return m && m.task === id && (m.claim === undefined || token === undefined || m.claim === token) ? m : undefined;
  };
  const holder: MemberHolder = {
    name,
    holds: () => record() !== undefined,
    apply: () => {
      const m = record();
      if (!m?.worktree || !m.base || !graph) return { ok: true };
      const applied = applyWorktree(store, m.worktree, m.base, message, sharePaths(graph));
      if (applied.ok) return { ok: true, files: applied.files };
      return {
        ok: false,
        reason:
          `could not apply ${name}'s changes to the main tree (${applied.files.join(", ")}): ${applied.error}. ` +
          `They are kept as commit ${applied.commit.slice(0, 10)}; rerun the node to redo it on the current tree.`,
      };
    },
    release: () => {
      if (record()) updateMember(store, name, { state: "idle", task: undefined, claim: undefined, base: undefined });
    },
  };
  return holder.holds() ? holder : undefined;
}
