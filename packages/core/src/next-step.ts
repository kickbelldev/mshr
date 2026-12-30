import { claimContinuing, readyLeadNodes, type ClaimedClientTask } from "./client.js";
import { descendants } from "./graph.js";
import { awaitsAnswer } from "./message-log.js";
import { routeOf } from "./runners.js";
import { deriveState, type GraphState } from "./state.js";
import { isDepSatisfied } from "./node-state.js";
import type { Store } from "./store.js";
import { isLooking, modelOf, type ClientWorker } from "./worker-log.js";

/**
 * 서브에이전트가 작업을 끝내면서 남은 작업을 스스로 가져가는 규칙 (msh done --next).
 *
 * 배정은 여전히 리드가 정한다: 리드가 넘길 때 허락한 수(msh next --all --more N)만큼만, 리드 몫으로 준비된 작업만 가져간다.
 * 여기서 막는 것은 리드가 고른 적 없는 짝이 잘못될 때다.
 * - 자기가 한 일의 결과를 쓰는 작업은 가져가지 않는다. 검토와 종합을 만든 쪽이 스스로 하지 않게 한다.
 * - 띄울 때 정해진 모델과 다른 model의 작업은 가져가지 않는다.
 * - 이전 서브에이전트가 아직 고치고 있을 수 있는 작업은 리드가 먼저 멈춰야 하므로 남겨 둔다.
 */

/** 준비됐다면 이 서브에이전트가 가져가도 되는 작업인가. */
function suits(state: GraphState, w: ClientWorker): (id: string) => boolean {
  const graph = state.graph!;
  // 자기가 한 작업 자체는 된다: 검사에서 되돌아온 작업은 했던 쪽이 가장 잘 안다.
  const mine = new Set(w.steps);
  const after = new Set(w.steps.filter((id) => graph.nodes[id]).flatMap((id) => [...descendants(graph, [id])].filter((x) => x !== id)));
  return (id) => (!after.has(id) || mine.has(id)) && modelOf(graph, id) === w.model && !state.strayWorkers.has(id);
}

function pick(state: GraphState, w: ClientWorker, ready: string[]): string | undefined {
  const open = ready.filter(suits(state, w));
  return open.find((id) => w.steps.includes(id)) ?? open[0];
}

/** 가져갈 작업이 곧 준비되는가: 남은 앞 작업이 모두 명령이다. 에이전트나 사용자를 기다리는 것은 얼마나 걸릴지 모른다. */
function comingUp(state: GraphState, w: ClientWorker): boolean {
  const graph = state.graph!;
  const suitable = suits(state, w);
  const soon = (id: string): boolean => (graph.nodes[id]!.needs ?? []).every((dep) =>
    isDepSatisfied(graph, state.nodes, dep) ||
    (routeOf(graph, graph.nodes[dep]!).kind === "run" && ["pending", "running"].includes(state.nodes.get(dep)?.status ?? "") && soon(dep)));
  return [...state.nodes].some(([id, ns]) =>
    ns.status === "pending" && routeOf(graph, graph.nodes[id]!).kind === "lead" && !awaitsAnswer(state, id) && suitable(id) && soon(id));
}

/** 리드가 넘길 준비된 작업. 다음 작업을 찾는 서브에이전트가 곧 가져갈 것은 뺀다 (msh wait가 리드를 헛되이 깨우지 않게). */
export function readyForLead(state: GraphState, now = Date.now()): string[] {
  let ready = readyLeadNodes(state);
  if (state.stopped) return ready;
  for (const w of state.workers.values()) {
    const taken = isLooking(w, now) ? pick(state, w, ready) : undefined;
    if (taken !== undefined) ready = ready.filter((id) => id !== taken);
  }
  return ready;
}

export type NextStep =
  | { kind: "task"; task: ClaimedClientTask }
  /** 곧 준비될 작업이 있다. */
  | { kind: "wait" }
  | { kind: "none" };

/**
 * token으로 방금 작업을 끝낸 서브에이전트에게 다음 작업을 준다. 고르기와 배정은 한 잠금 안에서 한다.
 * last: 더 기다리지 않는다. 줄 것이 없으면 그만둔 것으로 기록해, 리드가 빈자리를 바로 쓸 수 있게 한다.
 */
export function takeNextStep(store: Store, token: string, last = false): NextStep {
  return store.withLock((): NextStep => {
    const state = deriveState(store.events());
    const w = [...state.workers.values()].find((x) => x.token === token && x.lookingSince !== undefined);
    if (!w) return { kind: "none" };
    const leave = () => store.append({ type: "leave", worker: w.id });
    if (!state.stopped) {
      const id = pick(state, w, readyLeadNodes(state));
      try {
        const task = id === undefined ? undefined : claimContinuing(store, w, id);
        if (task) return { kind: "task", task };
      } catch (e) {
        leave();
        throw e;
      }
      if (!last && comingUp(state, w)) return { kind: "wait" };
    }
    leave();
    return { kind: "none" };
  });
}
