/**
 * 지도 칸의 크기. 배치는 화면에 그리기 전에 정하므로 글자 폭은 어림한다. 어림이 빗나가면 말줄임으로 처리한다.
 * CSS(graph.css)는 여기서 정한 폭과 높이를 그대로 쓴다.
 */
import type { MapNode } from "@mshr/core";
import { agentName, phaseIn, resultOf, type Task } from "./format.js";
import { labelsOf, type Labels, type Unit } from "./groups.js";
import type { Phase } from "./phase.js";

export const CARD_W = 204;
/** 제목 한 줄, 글이 넘쳐 늘어나는 높이, 그리고 글이 쓰는 폭: 양쪽의 그림과 여백을 뺀다 (graph.css, 데스크톱 앱의 graph.rs). */
const SMALL = { height: 38, line: 17, title: CARD_W - 77 };
const BIG = { height: 62, line: 18, title: CARD_W - 82, about: CARD_W - 57, aboutLine: 17 };

/** 끝났거나 아직 차례가 아니면 볼 것이 제목뿐이다. */
const BRIEF: Phase[] = ["done", "pending", "blocked", "queued", "removed"];
const isBrief = (n: Task) => !n.asking && BRIEF.includes(phaseIn(n));

/** 큰 카드의 둘째 줄에 적을 실패한 까닭. 실패하지 않았거나 남긴 말이 없으면 없다. */
export const reasonOf = (n: Task) => (!n.asking && phaseIn(n) === "failed" ? resultOf(n) : undefined);

/** 카드 하나의 크기. big: 지금 볼 것이 있어 제목 아래에 한 줄 더 적는다. 데스크톱 앱도 이것을 쓴다. */
export function cardSize(n: Task, brief = isBrief(n)): { width: number; height: number; big?: true } {
  const title = textWidth(n.title ?? n.id, 13);
  if (brief) return { width: CARD_W, height: SMALL.height + (title > SMALL.title ? SMALL.line : 0) };
  const long = textWidth(reasonOf(n) ?? "", 12) > BIG.about;
  return { big: true, width: CARD_W, height: BIG.height + (title > BIG.title ? BIG.line : 0) + (long ? BIG.aboutLine : 0) };
}

export const ROW_H = 28;
export const HEAD_H = 32;
export const FOLD_H = 28;
/** 갈래가 이보다 많으면 다 끝난 갈래를 접는다. */
export const FOLD_OVER = 10;

const WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/;
export function textWidth(text: string, size: number): number {
  let width = 0;
  for (const c of text) width += WIDE.test(c) ? 1 : /[A-Z@%&MWmw]/.test(c) ? 0.74 : /[\sijltfI.,:;'|()·-]/.test(c) ? 0.33 : 0.58;
  return width * size;
}
const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, Math.ceil(value)));

export interface Cell extends Unit {
  labels?: Labels;
  /** 접지 않은 줄 (rows의 순번) */
  shown: number[];
  /** 다 끝난 줄의 수. 접을 수 있는 묶음에만 있다. */
  finished: number;
  width: number;
  height: number;
  /** 카드 하나일 때: 큰 카드 */
  big?: true;
  labelWidth: number;
  columnWidths: number[];
}

/** open: 끝난 갈래도 펼친다. keep: 접힌 갈래에 있어도 보여야 하는 작업 (선택한 작업). */
export function sizeUnit(unit: Unit, open: boolean, keep: string | null): Cell {
  const { rows } = unit;
  const all = rows.map((_, i) => i);
  if (rows.length === 1) return { ...unit, shown: all, finished: 0, labelWidth: 0, columnWidths: [], ...cardSize(rows[0]![0]!) };
  const labels = labelsOf(rows);
  const labelWidth = labels ? clamp(56, Math.max(...labels.rows.map((s) => textWidth(s, 12.5))) + 22, 170) : 0;
  // 한 단계짜리 묶음은 폭이 남으므로 칸마다 맡은 쪽도 적는다.
  const single = rows[0]!.length === 1;
  const byWidth = single ? clamp(0, Math.max(...rows.map((row) => textWidth(agentName(row[0]!) ?? "", 11.5) + 8)), 130) : 0;
  const columnWidths = rows[0]!.map((_, c) => byWidth + (labels
    ? clamp(86, textWidth(labels.columns[c]!, 11.5) + 40, 148)
    : clamp(110, Math.max(...rows.map((row) => textWidth(row[c]!.title ?? row[c]!.id, 12.5))) + 107, single ? 270 : 190)));
  const done = all.filter((i) => rows[i]!.every((n) => phaseIn(n) === "done"));
  const foldable = rows.length > FOLD_OVER && done.length > 0;
  const shown = foldable && !open ? all.filter((i) => !done.includes(i) || rows[i]!.some((n) => n.id === keep)) : all;
  const width = labelWidth + columnWidths.reduce((a, b) => a + b, 0) + 2;
  return {
    ...unit, labels, shown, finished: foldable ? done.length : 0, labelWidth, columnWidths, width,
    height: HEAD_H + shown.length * ROW_H + (foldable ? FOLD_H : 0) + 2,
  };
}
