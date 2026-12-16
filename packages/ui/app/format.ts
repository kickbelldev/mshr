import type { MapData, MapNode, MapSegment } from "@mshr/core";
import { useEffect, useRef, useState } from "preact/hooks";
import { PHASE_SHORT, phaseOf, type Phase } from "./phase.js";

/** 접힌 완료 목록에서는 숨은 행 대신 목록을 여는 제목에 포커스를 둔다. */
export function focusTask(row?: HTMLElement | null) {
  const summary = row?.closest("details:not([open])")?.querySelector("summary");
  (summary ?? row)?.focus({ preventScroll: true });
}

/** 화면을 띄운 쪽(MCP 앱)이 주는 조작. msh map HTML 한 장에는 없다. */
export interface Controls {
  live?: boolean;
  projects?: string[];
  cwd?: string;
  onPick?: (project: string) => void;
  onRefresh?: () => void;
  onSidePanel?: () => void;
  /** 그래프가 없거나 마지막 조회에 실패했을 때 보여 줄 말. 이때도 프로젝트 선택과 새로 고침은 남는다. */
  message?: string;
}

/** 요소의 내용 폭 (안쪽 여백·스크롤바 제외). 따라가는 값과 지금 값을 같은 식으로 잰다. */
function contentWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

/**
 * 요소의 내용 폭을 따라간다. 처음 그릴 때는 0.
 * settled(): 지금 화면의 폭이 따라간 값과 같은지 — 같으면 이 폭으로 그린 배치가 최종이다.
 * 다르면 곧 크기 변화 알림이 와서 다시 그린다 (예: 상세 패널이 열려 그래프 칸이 좁아진 직후).
 */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(contentWidth(el)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const settled = () => !!ref.current && Math.abs(contentWidth(ref.current) - width) < 0.5;
  return [ref, width, settled] as const;
}

export const secs = (s: number) => (s < 90 ? `${s.toFixed(1)}s` : s < 5400 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`);
export const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** core가 정해 실어 준 단계. 예전 데이터(phase 없음)만 같은 규칙(phaseOf)으로 계산한다. */
export const phaseIn = (n: MapNode): Phase => n.phase ?? phaseOf(n);

/** 상세 칩의 상태: 단계에 누가 맡았는지·누구를 기다리는지를 붙인다. */
export const statusLabel = (n: MapNode) => {
  const p = phaseIn(n);
  if (p === "lead" || p === "member") return `waiting for ${n.owner ?? "agent"}`;
  if (p === "working" && n.claimedBy) return `working · ${n.claimedBy}`;
  if (p === "done") return n.status === "succeeded" ? "done" : n.status;
  return PHASE_SHORT[p];
};
export type Paths = Map<string, Set<string>>;

export function description(n: MapNode, paths: Paths) {
  const roots = paths.get(n.id);
  if (roots?.size) return `Blocked by ${[...roots].join(", ")}`;
  if (phaseIn(n) === "failed") return [n.optional && "Optional", n.summary || "Failed"].filter(Boolean).join(" · ");
  return [statusLabel(n), !n.claimedBy && n.route?.kind === "headless" && n.owner].filter(Boolean).join(" · ");
}

/** 카드에 적는 담당: 맡은 쪽, 없으면 맡을 쪽. */
export const handler = (n: MapNode) => {
  if (n.status === "claimed" && n.claimedBy) return n.claimedBy;
  if (n.kind !== "agent") return undefined;
  return n.route?.kind === "lead" ? "lead" : n.owner;
};
export const who = (n: MapNode) => {
  if (n.kind !== "agent" || !n.owner) return undefined;
  const settings = Object.entries(n.modelEnv ?? {})
    .filter(([name, value]) => value && name !== "MSHR_MODEL_TIER")
    .map(([name, value]) => `${name}=${value}`);
  return [n.owner, n.model, ...settings].filter(Boolean).join(" · ");
};

/**
 * 같은 이름으로 계획을 교체하면 planId이 바뀐다. 같은 계획을 다시 읽을 때만 화면 상태를 유지한다.
 */
export const targetOf = (data: MapData, controls: Controls): string =>
  JSON.stringify([controls.cwd ?? "", data.graph ?? "", data.planId ?? data.startedAt]);

export type Selection = Pick<MapNode, "id" | "origin" | "removed">;
/** 그래프에 이 노드를 보여 달라는 요청. seq는 요청마다 늘어난다. */
export type Reveal = { id: string; seq: number };

/** 조회 사이에 삭제 후 같은 ID로 다시 추가한 노드는 origin이 다르다. */
export function selectionIn<T extends Selection>(nodes: T[], picked: Selection | null): T | null {
  if (!picked) return null;
  return nodes.find((n) => n.id === picked.id && n.origin === picked.origin && n.removed === picked.removed) ?? null;
}

/** 구간 상태의 색. 상태는 core가 정해 준 값(MapSegment.status)만 쓴다. */
const SEG_TONE: Record<MapSegment["status"], string> = {
  running: "work",
  waiting: "wait",
  stopped: "stop",
  succeeded: "ok",
  failed: "fail",
  cached: "cache",
  skipped: "cache",
};
export const segTone = (s: MapSegment) => SEG_TONE[s.status] ?? "cache";
