/**
 * 앱이 그대로 그릴 화면 한 장. 무엇을 어디에 어떤 말로 보일지는 모두 여기서 정하고, Rust 쪽은 그리기만 한다.
 * 배치, 묶음, 단계, 문구는 지도 화면(packages/ui/app)의 함수를 그대로 쓴다: 앱이 같은 규칙을 다시 만들지 않는다.
 */
import type { MapData, MapMessage, MapNode, MapParty, RunState } from "@mshr/core";
import { blockingPaths } from "@mshr/core/phase";
import { crewOf, hasCrew, involves } from "../../ui/app/crew.js";
import {
  agentName, agentOf, executor, forUser, handler, kindLabel, latestAddition, memberRoute, noteOf, oneLine, partyName, phaseIn, runName, runnerLabel, secs,
  selectionIn, shortStatus, showTaskId, statusLabel, summaryLine, took, type Controls, type Selection, type Task, withQuestions, withTaskLabels,
} from "../../ui/app/format.js";
import { highlight, layoutFor, pickDirection } from "../../ui/app/graph.js";
import { unitsOf } from "../../ui/app/groups.js";
import { attentionOf, attentionReason, BAR_TASKS_MAX, captionOf, summaryOf } from "../../ui/app/header.js";
import { columnProvider, paths as icons, statusIcon } from "../../ui/app/icons.js";
import type { Direction } from "../../ui/app/layout.js";
import type { Phase } from "../../ui/app/phase.js";
import { providerOf, type Provider } from "../../ui/app/providers.js";
import { picksOf } from "../../ui/app/reply.js";
import { sizeUnit, type Cell } from "../../ui/app/size.js";
import { tickLabel } from "../../ui/app/timeline.js";
import { blocksOf, plain, type Block } from "./blocks.js";
import type { Lead } from "./requests.js";

/** 사용자가 고르고 펼친 것. */
export interface Look {
  /** 그래프가 놓일 폭 (상세 패널을 뺀 창 전체). */
  width: number;
  picked: Selection | null;
  phase: Phase | null;
  unfolded: Record<string, boolean>;
  /** 지금 보고 있는 방향. 폭이 그대로면 작업이 늘어도 지킨다. */
  shown?: { width: number; direction: Direction };
}

/** 작업 종류의 그림: 선으로 그린 아이콘(path)이나 실행하는 쪽의 로고(svg). */
interface Mark { icon?: string; logo?: string; label: string }
interface Row {
  id: string; title: string; mono: boolean;
  tone: Phase; look: string; icon: string;
  mark: Mark; by?: string; note: string;
}
interface Item extends Row { selected: boolean; dim: boolean; fresh: boolean }
interface Table {
  id: string; name: string; labeled: boolean; count: number; fresh: boolean;
  labelWidth: number; columnWidths: number[];
  columns: { label: string; mark: Mark }[];
  rows: { label?: string; fresh: boolean; items: Item[] }[];
  fold?: { open: boolean; label: string };
}
interface Said { from: Party; to: Party[]; when: string; text: Block[]; answer?: Block[]; note?: string }
interface Party { name: string; id?: string; mark?: Mark }
export interface Ask {
  /** 이 물음에만 붙는 이름. 물음이 바뀌면 달라진다. */
  key: string; kind: "answer" | "approval"; id?: string; who: Party;
  /** 알림에 쓸 한 줄 */
  line: string;
  question: Block[]; context: Block[];
  options: { text: string; pick: string; recommended: boolean }[];
  basis: { row: Row; summary?: string }[];
}
interface Detail {
  row: Row; id?: string; chips: { text: string; tone?: Phase }[];
  sections: { title: string; blocks?: Block[]; rows?: Row[]; error?: boolean }[];
  messages: Said[];
}

export interface Scene {
  title: string; live: boolean; message?: string; caption: string;
  /** 앱에서 맡긴 일이면 그 요청과 리드. 계획이 생기기 전에는 이것만 보인다. */
  request?: {
    /** 쓰던 말을 일마다 따로 두려고 앱이 쓰는 이름 */
    key: string; agent: Mark; talk: { mine: boolean; text: Block[] }[];
    line: string; tone: Phase; look: string; icon: string; doing?: string; failed: boolean; action?: "stop" | "resume";
  };
  /** 보고 있는 계획. 바뀌면 앱은 스크롤을 처음으로 되돌린다. */
  plan: string;
  map?: {
    progress: string; stats: { value: string; name: string; failed: boolean }[];
    bars: { tone: Phase; weight: number }[];
    keys: { tone: Phase; label: string; on: boolean }[];
    todo: { row: Row; why: string }[];
    width: number; height: number; direction: Direction;
    edges: { d: string; tone: "plain" | "hot" | "dim" }[];
    cells: { x: number; y: number; width: number; height: number; item?: Item; table?: Table }[];
    /** 고른 작업이 없을 때도 옆 칸을 둘지. 실행 중에 폭이 바뀌지 않게 일이 있는 그래프에서는 늘 둔다. */
    side: boolean;
    asks: Ask[]; crew: Row[]; messages: Said[]; detail?: Detail;
  };
}

const markOf = (node: MapNode, provider: Provider | undefined): Mark => provider
  ? { logo: provider.logo, label: `${kindLabel(node)} · ${provider.label}` }
  : { icon: icons[node.kind], label: kindLabel(node) };

function rowOf(n: Task, now: number): Row {
  const status = statusIcon(n);
  return {
    id: n.id, title: n.title ?? n.id, mono: !n.title,
    tone: status.phase, look: status.look, icon: icons[status.icon],
    mark: markOf(n, providerOf(agentOf(n))), by: agentName(n), note: noteOf(n, now),
  };
}

const written = (n: MapNode, text: string) => (n.kind === "run" ? plain(text) : blocksOf(text));

/** 보고 있는 일의 리드. */
export interface LeadHere extends Lead { stalled: boolean; run?: RunState }

function requestOf(lead: LeadHere): Scene["request"] {
  const provider = providerOf(lead.agent)!;
  const [line, tone, look, icon] = lead.state === "working" ? ["Leading this work", "working", "working", "working"] as const
    : lead.stalled ? ["Stopped before finishing", "blocked", "blocked", "blocked"] as const
    : lead.state === "failed" ? ["Failed", "failed", "failed", "failed"] as const
    : lead.state === "stopped" ? ["Stopped", "blocked", "blocked", "blocked"] as const
    : lead.run === "user" ? ["Waiting for you", "queued", "queued", "waiting"] as const
    : ["Finished", "done", "done", "done"] as const;
  return {
    key: lead.name, talk: lead.talk.map(({ mine, text }) => ({ mine, text: blocksOf(text) })), agent: { logo: provider.logo, label: provider.label }, line, tone, look, icon: icons[icon],
    doing: lead.doing, failed: lead.state === "failed",
    action: lead.state === "working" ? "stop" : lead.stalled || lead.state === "failed" ? "resume" : undefined,
  };
}

/** 지도 화면의 App과 같은 순서로 고른다: 이름 정리 → 보일 작업 → 막힌 까닭 → 강조. */
export function sceneOf(source: MapData | null, controls: Controls, look: Look, lead?: LeadHere): Scene {
  const head = {
    title: oneLine(source?.title ?? lead?.text ?? runName(source ?? {}, controls.cwd)),
    live: !!source && !!controls.live, message: controls.message, request: lead && requestOf(lead),
    plan: `${controls.cwd ?? ""}\0${source?.graph ?? ""}\0${source?.planId ?? source?.startedAt ?? ""}`,
  };
  if (!source) return { ...head, caption: controls.cwd ?? "" };

  const data = withQuestions(withTaskLabels(source));
  const now = data.duration;
  const nodes: Task[] = data.nodes.filter((n) => n.status !== "removed");
  const row = (n: Task) => rowOf(n, now);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const blocked = blockingPaths(nodes.map((n) => ({ ...n, phase: phaseIn(n) })));
  const selected = selectionIn(nodes, look.picked);
  const lit = look.phase ? new Set(nodes.filter((n) => phaseIn(n) === look.phase).map((n) => n.id)) : null;
  const path = selected && !lit?.size ? highlight(nodes, selected.id, blocked, false) : null;
  const visible = lit?.size ? lit : path?.visible;
  const summary = summaryOf(data);

  const cells = unitsOf(nodes).map((u) => sizeUnit(u, !!look.unfolded[u.id], selected?.id ?? null));
  const [right, down] = [layoutFor(cells, "right"), layoutFor(cells, "down")];
  const direction = pickDirection(look.width, right, down, look.shown?.width === look.width ? look.shown.direction : undefined);
  const lay = direction === "right" ? right : down;
  const cellOf = new Map(cells.flatMap((c) => c.rows.flat().map((n) => [n.id, c.id] as const)));
  const hot = new Set<string>();
  if (path) for (const n of nodes) for (const dep of n.needs) if (path.hot(dep, n.id)) hot.add(`${cellOf.get(dep)}>${cellOf.get(n.id)}`);
  const edges = lay.edges.map(({ from, to, d }) => ({ d, tone: hot.has(`${from}>${to}`) ? "hot" as const : visible ? "dim" as const : "plain" as const }));

  const added = latestAddition(data);
  const fresh = (n: MapNode) => added > 0 && n.origin === added;
  const item = (n: Task): Item => ({ ...row(n), selected: n.id === selected?.id, dim: !!visible && !visible.has(n.id), fresh: fresh(n) });

  return {
    ...head,
    // 앱이 지은 그래프 이름과 파일은 사용자가 정한 것이 아니라 보이지 않게 한다.
    caption: captionOf(lead ? { ...data, title: head.title, graph: undefined, source: "-" } : data, controls.cwd),
    map: {
      progress: `${summary.outcome}${summary.done} / ${summary.total} completed`,
      stats: summary.stats.map(([value, name, tone]) => ({ value, name, failed: tone === "fail" })),
      bars: summary.phases.flatMap(({ phase, tasks }) => (summary.total > BAR_TASKS_MAX ? [{ tone: phase, weight: tasks.length }] : tasks.map(() => ({ tone: phase, weight: 1 })))),
      keys: summary.phases.map(({ phase, label }) => ({ tone: phase, label, on: !!lit?.size && look.phase === phase })),
      todo: attentionOf(data, true).map((n) => ({ row: row(n), why: attentionReason(n, blocked) })),
      width: lay.width, height: lay.height, direction,
      // 강조한 선을 마지막에 그려 흐린 선에 가리지 않게 한다.
      edges: [...edges.filter((e) => e.tone !== "hot"), ...edges.filter((e) => e.tone === "hot")],
      cells: cells.map((c) => {
        const { x, y, width, height } = lay.boxes.get(c.id)!;
        return { x, y, width, height, ...(c.rows.length === 1 ? { item: item(c.rows[0]![0]!) } : { table: tableOf(c, item, fresh, !!look.unfolded[c.id]) }) };
      }),
      side: hasCrew(data) || nodes.some((n) => n.kind === "approval"),
      asks: asksOf(data, byId, row),
      crew: crewOf(data).map(row),
      messages: [...(data.messages ?? [])].reverse().filter((m) => !forUser(m)).map((m) => saidOf(m, data)),
      detail: selected ? detailOf(selected, data, nodes, blocked, row) : undefined,
    },
  };
}

function tableOf(c: Cell, item: (n: Task) => Item, fresh: (n: MapNode) => boolean, open: boolean): Table {
  const { rows, labels } = c;
  const isNew = rows.map((r) => r.every(fresh));
  const allNew = isNew.every(Boolean);
  const kind = kindLabel(rows[0]![0]!).toLowerCase();
  const hidden = rows.length - c.shown.length;
  return {
    id: c.id, name: `${rows.length} parallel ${rows[0]!.length > 1 ? "branches" : `${kind}s`}`, labeled: !!labels, count: rows.length, fresh: allNew,
    labelWidth: c.labelWidth, columnWidths: c.columnWidths,
    columns: labels ? labels.columns.map((label, i) => {
      const column = rows.map((r) => r[i]!);
      return { label, mark: markOf(column[0]!, columnProvider(column)) };
    }) : [],
    rows: c.shown.map((i) => ({ label: labels?.rows[i], fresh: !allNew && isNew[i]!, items: rows[i]!.map(item) })),
    ...((open ? c.finished : hidden) > 0 ? { fold: { open, label: open ? "Hide finished" : `Show ${hidden} finished` } } : {}),
  };
}

function partyOf(p: MapParty, data: MapData): Party {
  const node = p.kind === "agent" ? data.nodes.find((n) => n.id === p.node) : undefined;
  return { name: partyName(p, data), ...(node ? { id: node.id, mark: markOf(node, providerOf(agentOf(node))) } : {}) };
}

function saidOf(m: MapMessage, data: MapData): Said {
  const ended = data.pace === "stop";
  return {
    from: partyOf(m.from, data), to: m.to.map((p) => partyOf(p, data)),
    when: ended ? tickLabel(m.t) : `${tickLabel(Math.max(0, data.duration - m.t))} ago`,
    text: blocksOf(m.text), answer: m.answer && blocksOf(m.answer.text),
    note: m.waitingOn ? `Waiting for ${partyName(m.waitingOn, data)}` : m.closed ? "Closed without an answer" : undefined,
  };
}

function asksOf(data: MapData, byId: Map<string, Task>, row: (n: Task) => Row): Ask[] {
  const basis = (n: MapNode | undefined) => (n?.needs ?? []).flatMap((id) => byId.get(id) ?? []).map((b) => ({ row: row(b), summary: summaryLine(b) }));
  const asked = (data.messages ?? []).filter(forUser).map((m): Ask => {
    const who = partyOf(m.from, data);
    const picks = picksOf(m.options ?? []);
    return {
      key: m.id, kind: "answer", id: who.id, who, line: oneLine(m.text), question: blocksOf(m.text), context: m.context ? blocksOf(m.context) : [],
      options: (m.options ?? []).map((text, i) => ({ text: oneLine(text), pick: picks[i]!, recommended: i === m.recommended })),
      basis: m.context ? [] : basis(byId.get(who.id ?? "")),
    };
  });
  const waiting = data.nodes.filter((n) => n.ask && phaseIn(n) === "user").map((n): Ask => ({
    key: n.ask!, kind: "approval", id: n.id, who: { name: n.title ?? "Approval", id: n.id, mark: markOf(n, undefined) }, line: oneLine(n.text), question: blocksOf(n.text), context: [], options: [], basis: basis(n),
  }));
  return [...asked, ...waiting];
}

function detailOf(n: Task, data: MapData, nodes: Task[], blocked: Map<string, Set<string>>, row: (n: Task) => Row): Detail {
  const phase = phaseIn(n);
  const worker = executor(n);
  const roots = blocked.get(n.id);
  const chips: Detail["chips"] = [{ text: worker ? shortStatus(n) : statusLabel(n), tone: statusIcon(n).phase }];
  for (const text of [
    kindLabel(n), worker && `Worker · ${worker}`, phase !== "member" && memberRoute(n), runnerLabel(n),
    n.answeredBy && (n.answeredBy === "user" ? "You answered here" : "Recorded by the lead"),
    n.optional && "optional", n.origin > 0 && `added by edit ${n.origin}`,
  ]) if (text) chips.push({ text });
  const sections: Detail["sections"] = [];
  const add = (title: string, more: Omit<Detail["sections"][number], "title">) => sections.push({ title, ...more });
  const links = (title: string, list: Task[]) => { if (list.length) add(`${title} · ${list.length}`, { rows: list.map(row) }); };
  if (n.summary) add("Summary", { blocks: written(n, n.summary), error: phase === "failed" });
  if (n.result !== undefined) add("Result", { blocks: plain(JSON.stringify(n.result, null, 2)) });
  if (n.outputs?.length) add("Outputs", { blocks: plain(n.outputs.join("\n")) });
  links("Blocked by", nodes.filter((o) => roots?.has(o.id)));
  links("Needs", nodes.filter((o) => n.needs.includes(o.id) && !roots?.has(o.id)));
  links("Needed by", nodes.filter((o) => o.needs.includes(n.id)));
  add(n.kind === "agent" ? "Instruction" : n.kind === "approval" ? "Question" : "Command", { blocks: written(n, n.text) });
  const tries = n.segments.filter((s) => s.kind !== "wait");
  if (tries.length) add(`Attempts · ${tries.length}`, { blocks: tries.map((s) => ({
    kind: "text", runs: [{ text: `${secs(s.start)} – ${s.end === undefined ? "…" : secs(s.end)}  ` }, { text: s.status, bold: true }, ...(s.costUsd ? [{ text: `  $${s.costUsd.toFixed(2)}` }] : [])],
  })) });
  return {
    row: row(n), id: showTaskId(n) ? n.id : undefined, chips, sections,
    messages: (data.messages ?? []).filter((m) => involves(m, n.id) && !forUser(m)).map((m) => saidOf(m, data)),
  };
}
