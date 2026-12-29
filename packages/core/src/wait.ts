import { currentPlan, eventsSincePlan } from "./plan.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import { clientSlotsFull, clientWorking, readyLeadNodes } from "./client.js";
import { writeCursor } from "./cursor.js";
import { leadMessages } from "./talk.js";
import { type TimedEvent } from "./events.js";
import { workerStatus } from "./worker-file.js";
import { membersActive, orgSignals, signalKey, type Signal, type TouchedRecord } from "./members.js";
import { loadMembers } from "./session.js";
import { hasPendingReshape, hasPendingWork } from "./reshape.js";
import { deriveState, isOk, isRequiredFailure, type GraphState } from "./state.js";
import type { Store } from "./store.js";
import { userReplies } from "./user-reply.js";

/** wait의 알림 커서와 무관하게 현재 그래프 전체의 결과를 판단한다. */
export function runOutcome(state: GraphState): "done" | "failed" | "incomplete" {
  if (state.failedReshapes.size || [...state.nodes.keys()].some((id) => isRequiredFailure(state.graph, state.nodes, id))) return "failed";
  if (!state.nodes.size || hasPendingReshape(state)) return "incomplete";
  return [...state.nodes.values()].every((ns) => isOk(ns.status) || ns.status === "failed") ? "done" : "incomplete";
}

export type WaitReason = "agent" | "failed" | "done" | "approval" | "message" | "reply" | "budget" | "stopped" | "idle" | "org" | "long-claim" | "timeout";

const isAsking = (state: GraphState, id: string) => state.nodes.get(id)?.status === "ready" && state.asks.has(id);

/** 앞의 것부터 알린다. */
const NEWS = ["failed", "budget", "approval", "message"] as const;
type News = (typeof NEWS)[number];

/**
 * events[start..]에서 리드가 아직 못 들은 소식(필수 노드의 실패, 실패한 모양 변경, 예산 상한, 사용자에게 물을 새 물음, 에이전트가 보낸 말)과 그 이벤트 위치.
 * 이미 풀린 실패는 뺀다. 같은 노드가 직전 실패와 같은 출력으로 또 실패한 것도 새 소식이 아니다 (msh status에는 보인다).
 */
function unreadNews(state: GraphState, events: TimedEvent[], start: number): { reason: News; index: number }[] {
  const first = (currentPlan(events)?.index ?? -1) + 1;
  start = Math.max(start, first);
  // optional 노드의 실패는 아래를 막지 않으므로 깨우지 않고, 끝남 판정에서도 끝난 것으로 본다. 자동 재시도 중인 노드도 알리지 않는다.
  const required = (id: string) => isRequiredFailure(state.graph, state.nodes, id);
  const repeat = (i: number): boolean => {
    const e = events[i]!;
    if (e.type !== "finish") return false;
    for (let j = i - 1; j >= first; j--) {
      const p = events[j]!;
      if (p.type === "finish" && p.id === e.id) return p.status === "failed" && p.outputHash === e.outputHash && p.summary === e.summary;
    }
    return false;
  };
  const news: ReturnType<typeof unreadNews> = [...state.failedReshapeIndex.values()].filter((i) => i >= start).map((index) => ({ reason: "failed", index }));
  for (let index = start; index < events.length; index++) {
    const e = events[index]!;
    if (e.type === "finish" && e.status === "failed" && required(e.id) && !repeat(index)) news.push({ reason: "failed", index });
    else if (e.type === "stop" && e.ids?.some((id) => state.nodes.get(id)?.stopped && required(id))) news.push({ reason: "failed", index });
    else if (e.type === "budget") news.push({ reason: "budget", index });
    // 새 물음은 한 번만 깨운다: 사용자가 답할 때까지 다른 노드는 계속 돈다. 달리 진행할 것이 없으면 waitReason이 다시 알린다.
    else if (e.type === "ready" && e.ask !== undefined && isAsking(state, e.id)) news.push({ reason: "approval", index });
  }
  for (const m of state.messages) {
    if (m.forLead && m.leadIndex! >= start && (m.open || !m.question)) news.push({ reason: "message", index: m.leadIndex! });
  }
  return news;
}

/** events[start..]가 지난 wait 이후 새로 생긴 이벤트다. */
export function waitReason(state: GraphState, events: TimedEvent[], start: number, idle: boolean): WaitReason | null {
  // 자리가 다 찬 동안 남은 ready 노드는 리드가 할 일이 아니다. 하나가 끝나면 다시 알린다.
  if (readyLeadNodes(state).length > 0 && !clientSlotsFull(state, events)) return "agent";
  const news = unreadNews(state, events, start);
  const first = NEWS.find((reason) => news.some((n) => n.reason === reason));
  if (first) return first;
  // 끝난 노드가 남긴 모양 변경(계획 노드의 수정안, 펼칠 목록)이나 적용 실패한 변경이 있으면 아직 완료가 아니다.
  if (runOutcome(state) === "done") return "done";
  // 멈춘 그래프는 msh run 전까지 진행되지 않는다. 멤버나 서브에이전트가 일하는 중이어도 기다리게 두지 않는다.
  if (state.stopped) return "stopped";
  // 사용자가 화면에서 직접 한 답은 리드가 모른다. 더 급한 이유로 돌아갈 때도 결과에 함께 싣는다.
  if (userReplies(state, events, start).length > 0) return "reply";
  if (idle) {
    if ([...state.nodes.keys()].some((id) => isAsking(state, id))) return "approval";
    return leadMessages(state).length > 0 ? "message" : "idle";
  }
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

/**
 * 기록과 워커를 어긋나지 않게 함께 읽는다. 기록을 읽은 뒤에 워커가 마지막 노드를 끝내고 물러나면,
 * 옛 기록으로는 노드가 돌고 있는데 워커는 없어 끝난 그래프를 idle로 잘못 알린다. 워커가 없을 때 기록이 늘었으면 다시 읽는다.
 */
function observe(store: Store) {
  for (let events = store.events(); ; ) {
    const worker = workerStatus(store);
    if (worker.kind !== "free") return { events, worker };
    const latest = store.events();
    if (latest.length === events.length) return { events, worker };
    events = latest;
  }
}

/** 대기 중 한 번의 관찰. 단말 동기화와 다음 관찰까지 기다리는 일은 호출자가 맡는다. */
export function pollWait(store: Store, start: number, deadline: number, warn?: (message: string) => void) {
  const { events, worker } = observe(store);
  const state = deriveState(events);
  const members = loadMembers(store);
  if ("warning" in worker) warn?.(worker.warning);
  // 클라이언트 서브에이전트가 쥔 노드는 곧 그쪽이 msh done으로 끝낸다: 리드에게 idle로 알리지 않는다.
  const idle = worker.kind === "free" && !hasPendingWork(state, events, store) && !membersActive(state, members) && !clientWorking(state);
  let reason = waitReason(state, events, start, idle);
  // 진행이 멈춘 채 답만 기다릴 때도 팀 신호는 알린다 (기다리는 물음은 상태 표에 늘 나온다).
  const signals = reason && reason !== "idle" && reason !== "approval" ? [] : newSignals(store, events, state, members);
  // 오래 쥔 배정만 있으면 팀 구성 문제가 아니다: 리드가 볼 것은 서브에이전트다.
  if (signals.length > 0) reason = signals.every((s) => s.kind === "long-claim") ? "long-claim" : "org";
  reason ??= Date.now() >= deadline ? "timeout" : null;
  if (!reason) return null;
  // 노드를 먼저 넘기게 하되, 같이 있던 실패, 예산, 물음은 읽지 않은 채로 남겨 다음 wait가 알린다.
  const unread = reason === "agent" ? unreadNews(state, events, start).map((n) => n.index) : [];
  const cursor = Math.min(events.length, ...unread);
  writeCursor(store, cursor);
  const failedRequired = [...state.nodes.keys()].filter((id) => isRequiredFailure(state.graph, state.nodes, id));
  // 자리를 기다리며 남아 있는 노드. 자리가 더 있는 리드는 기다리지 않고 넘길 수 있다.
  const waitingForSlot = reason === "agent" ? [] : readyLeadNodes(state);
  return { reason, failedRequired, waitingForSlot, messages: leadMessages(state, start), replies: userReplies(state, events, start), signals, state, events };
}
