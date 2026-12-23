import { currentPlan, eventsSincePlan } from "./plan.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import { clientWorking } from "./client.js";
import { writeCursor } from "./cursor.js";
import { type TimedEvent } from "./events.js";
import { workerStatus } from "./worker-file.js";
import { membersActive, orgSignals, signalKey, type Signal, type TouchedRecord } from "./members.js";
import { routeOf } from "./runners.js";
import { loadMembers } from "./session.js";
import { hasPendingReshape, hasPendingWork } from "./reshape.js";
import { deriveState, isOk, isRequiredFailure, type GraphState } from "./state.js";
import type { Store } from "./store.js";

/** wait의 알림 커서와 무관하게 현재 그래프 전체의 결과를 판단한다. */
export function runOutcome(state: GraphState): "done" | "failed" | "incomplete" {
  if (state.failedReshapes.size || [...state.nodes.keys()].some((id) => isRequiredFailure(state.graph, state.nodes, id))) return "failed";
  if (!state.nodes.size || hasPendingReshape(state)) return "incomplete";
  return [...state.nodes.values()].every((ns) => isOk(ns.status) || ns.status === "failed") ? "done" : "incomplete";
}

export type WaitReason = "agent" | "failed" | "done" | "budget" | "stopped" | "idle" | "org" | "long-claim" | "timeout";

/**
 * events[start..]가 지난 wait 이후 새로 생긴 이벤트다.
 * 같은 노드가 직전 실패와 같은 출력으로 또 실패한 것은 새 소식이 아니므로 깨우지 않는다 (msh status에는 보인다).
 */
export function waitReason(state: GraphState, events: TimedEvent[], start: number, idle: boolean): WaitReason | null {
  const first = (currentPlan(events)?.index ?? -1) + 1;
  start = Math.max(start, first);
  const newEvents = events.slice(start);
  // optional 노드의 실패는 아래를 막지 않으므로 깨우지 않고, 끝남 판정에서도 끝난 것으로 본다.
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
    (e, k) => e.type === "finish" && e.status === "failed" && isRequiredFailure(state.graph, state.nodes, e.id) && !repeat(start + k),
  );
  const freshReshapeFailure = [...state.failedReshapeIndex.values()].some((i) => i >= start);
  const stoppedNode = newEvents.some((e) => e.type === "stop" && e.ids?.some((id) => state.nodes.get(id)?.stopped && isRequiredFailure(state.graph, state.nodes, id)));
  if (freshFailure || stoppedNode || freshReshapeFailure) {
    return "failed";
  }
  if (newEvents.some((e) => e.type === "budget")) return "budget";
  // 끝난 노드가 남긴 모양 변경(계획 노드의 수정안, 펼칠 목록)이나 적용 실패한 변경이 있으면 아직 완료가 아니다.
  if (runOutcome(state) === "done") return "done";
  // 멈춘 그래프는 msh run 전까지 진행되지 않는다. 멤버나 서브에이전트가 일하는 중이어도 기다리게 두지 않는다.
  if (state.stopped) return "stopped";
  if (idle) return "idle";
  return null;
}

const signalsPath = (store: Store) => join(store.dir, "signals.json");

export function touchedSince(events: TimedEvent[]): TouchedRecord[] {
  return eventsSincePlan(events).filter((e): e is TimedEvent & { type: "touched" } => e.type === "touched");
}

/** 리드에게 아직 알리지 않은 신호. 알린 것으로 기록한다. 조건이 사라진 신호는 기록에서 지워 다시 알릴 수 있게 한다. */
const SIGNAL_FORGET_MS = 10 * 60 * 1000;

function newSignals(store: Store, events: TimedEvent[], state: GraphState, members: ReturnType<typeof loadMembers>): Signal[] {
  const all = orgSignals(state, members, touchedSince(events)).filter(
    // unassigned는 wait가 agent 이유로 알린다. idle-members는 msh org에만 보인다:
    // 기다리는 멤버는 비용이 거의 없고, 옮겨서 도움이 되는 경우는 imbalance가 깨운다.
    (s) => s.kind !== "unassigned" && s.kind !== "idle-members",
  );
  // 알린 신호와 마지막으로 보인 시각. 화면 읽기가 흔들려 잠깐 사라졌다 다시 보이는 신호(사람이 답할 확인 창 등)는
  // 다시 알리지 않는다. 10분 넘게 안 보였을 때만 기록에서 지운다.
  let seen: Record<string, number> = {};
  try {
    if (existsSync(signalsPath(store))) {
      const raw = JSON.parse(readFileSync(signalsPath(store), "utf8")) as unknown;
      seen = Array.isArray(raw) ? Object.fromEntries(raw.map((k) => [String(k), Date.now()])) : (raw as Record<string, number>);
    }
  } catch {
    seen = {};
  }
  const now = Date.now();
  const fresh = all.filter((s) => seen[signalKey(s)] === undefined);
  for (const s of all) seen[signalKey(s)] = now;
  for (const [k, t] of Object.entries(seen)) if (now - t > SIGNAL_FORGET_MS) delete seen[k];
  replaceFile(signalsPath(store), JSON.stringify(seen));
  return fresh;
}

/** 대기 중 한 번의 관찰. 단말 동기화와 다음 관찰까지 기다리는 일은 호출자가 맡는다. */
export function pollWait(store: Store, start: number, deadline: number, warn?: (message: string) => void) {
  const events = store.events();
  const state = deriveState(events);
  const members = loadMembers(store);
  const worker = workerStatus(store);
  if ("warning" in worker) warn?.(worker.warning);
  // 클라이언트 서브에이전트가 쥔 노드는 곧 그쪽이 msh done으로 끝낸다: 리드에게 idle로 알리지 않는다.
  const idle = worker.kind === "free" && !hasPendingWork(state, events, store) && !membersActive(state, members) && !clientWorking(state);
  let reason = waitReason(state, events, start, idle);
  const signals = reason && reason !== "idle" ? [] : newSignals(store, events, state, members);
  // 오래 쥔 배정만 있으면 팀 구성 문제가 아니다: 리드가 볼 것은 서브에이전트다.
  if (signals.length > 0) reason = signals.every((s) => s.kind === "long-claim") ? "long-claim" : "org";
  reason ??= Date.now() >= deadline ? "timeout" : null;
  if (!reason) return null;
  const first = (currentPlan(events)?.index ?? -1) + 1;
  const effectiveStart = Math.max(start, first);
  const unreadReshape = [...state.failedReshapeIndex.values()].filter((i) => i >= effectiveStart);
  const cursor = reason === "agent" && unreadReshape.length > 0 ? Math.min(events.length, ...unreadReshape) : events.length;
  writeCursor(store, cursor);
  const failedRequired = [...state.nodes.keys()].filter((id) => isRequiredFailure(state.graph, state.nodes, id));
  return { reason, failedRequired, signals, state, events };
}
