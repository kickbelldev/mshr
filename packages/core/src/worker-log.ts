import type { TimedEvent } from "./events.js";
import type { NodeState } from "./node-state.js";
import type { GraphSpec } from "./types.js";

/**
 * 클라이언트 서브에이전트 하나가 이어서 한 일. 이벤트(claim, finish, leave)를 재생해 만든다. 무엇을 가져갈 수 있는지는 next-step.ts.
 *
 * msh는 서브에이전트를 직접 볼 수 없으므로 배정으로만 안다: 리드가 넘긴 첫 배정의 token이 그 서브에이전트의 id이고,
 * 이어서 가져간 배정에는 그 id가 적힌다. 배정이 이어지지 않고 끝나면 그 서브에이전트도 끝난 것으로 본다.
 */
export interface ClientWorker {
  /** 리드가 넘긴 첫 배정의 token. */
  id: string;
  client: string;
  /** 리드가 이 서브에이전트를 띄울 때 넘긴 작업. 클라이언트 화면의 이름이 이것이다. */
  startedAs: string;
  /** 띄울 때 정해진 모델 (노드의 model). 도중에 바꿀 수 없다. */
  model: string;
  /** 더 가져가도 되는 작업 수 (리드가 정한다). */
  more: number;
  /** 지금까지 맡은 작업들. */
  steps: string[];
  /** 지금, 또는 방금 끝낸 배정. */
  token: string;
  /** 방금 끝내고 다음 작업을 찾기 시작한 시각. 없으면 일하는 중. */
  lookingSince?: string;
}

/** 다음 작업을 기다리는 시간. 앞의 명령이 곧 끝날 때만 기다린다. msh done도 셸 도구의 제한(보통 2분) 안에 끝나야 한다. */
export const NEXT_WAIT_MS = 60_000;
/** 찾기 시작하고 이만큼 지나도 가져가지도 그만두지도 않았으면 도중에 끊긴 것으로 본다. */
const LOOKING_MAX_MS = NEXT_WAIT_MS + 15_000;

export const isLooking = (w: ClientWorker, now = Date.now()): boolean =>
  w.lookingSince !== undefined && now - Date.parse(w.lookingSince) < LOOKING_MAX_MS;

/** 일하고 있거나 다음 작업을 찾고 있는가. */
export const isActive = (w: ClientWorker | undefined, now = Date.now()): boolean => w !== undefined && (w.lookingSince === undefined || isLooking(w, now));

/** 그 작업에 쓸 모델. */
export const modelOf = (graph: GraphSpec, id: string): string => graph.nodes[id]?.model ?? "default";

export class WorkerLog {
  readonly workers = new Map<string, ClientWorker>();

  /** 노드 상태에 이벤트를 적용한 뒤에 부른다. */
  observe(e: TimedEvent, graph: GraphSpec | null, nodes: ReadonlyMap<string, NodeState>): void {
    if (e.type === "plan") this.workers.clear();
    const holds = (id: string, token: string) => nodes.get(id)?.status === "claimed" && nodes.get(id)?.claimToken === token;
    if (e.type === "claim" && e.client && graph && holds(e.id, e.token)) {
      const before = e.worker && this.workers.get(e.worker.id);
      this.workers.set(before ? before.id : e.token, before
        ? { ...before, more: before.more - 1, steps: [...before.steps, e.id], token: e.token, lookingSince: undefined }
        : { id: e.token, client: e.client, startedAs: e.id, model: modelOf(graph, e.id), more: e.more ?? 0, steps: [e.id], token: e.token });
    }
    if (e.type === "leave") this.workers.delete(e.worker);
    for (const w of this.workers.values()) {
      if (w.lookingSince !== undefined || holds(w.steps.at(-1)!, w.token)) continue;
      if (e.type === "finish" && e.next && e.claim === w.token) w.lookingSince = e.ts;
      else this.workers.delete(w.id);
    }
  }
}
