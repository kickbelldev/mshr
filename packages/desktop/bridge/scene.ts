/**
 * 앱이 그대로 그릴 화면 한 장. 무엇을 어디에 어떤 말로 보일지는 모두 여기서 정하고, Rust 쪽은 그리기만 한다.
 * 배치, 묶음, 단계, 문구는 지도 화면(packages/ui/app)의 함수를 그대로 쓴다: 앱이 같은 규칙을 다시 만들지 않는다.
 */
import type { MapData, MapMessage, MapNode, MapParty, RunState } from "@mshr/core";
import { headlineOf } from "@mshr/core/headline";
import { blockingPaths } from "@mshr/core/phase";
import { involves } from "../../ui/app/crew.js";
import {
  agentName, agentOf, executor, forUser, kindLabel, latestAddition, memberRoute, noteOf, oneLine, partyName, phaseIn, runName, runnerLabel, secs, skillsLabel,
  selectionIn, shortStatus, showTaskId, statusLabel, took, triesOf, type Controls, type Selection, type Task, withQuestions, withTaskLabels,
} from "../../ui/app/format.js";
import { highlight, layoutFor, pickDirection } from "../../ui/app/graph.js";
import { unitsOf, type Unit } from "../../ui/app/groups.js";
import { summaryOf } from "../../ui/app/header.js";
import { columnProvider, paths as icons, statusIcon } from "../../ui/app/icons.js";
import type { Direction } from "../../ui/app/layout.js";
import type { Phase } from "../../ui/app/phase.js";
import { providerOf, type Provider } from "../../ui/app/providers.js";
import { picksOf } from "../../ui/app/reply.js";
import { sizeUnit, textWidth, type Cell } from "../../ui/app/size.js";
import { tickLabel } from "../../ui/app/timeline.js";
import { blocksOf, plain, type Block } from "./blocks.js";
import type { Lead, Whereabouts } from "./requests.js";
import type { Halt } from "./works.js";

/** 사용자가 고르고 펼친 것. */
export interface Look {
  /** 그래프가 놓일 폭. */
  width: number;
  picked: Selection | null;
  unfolded: Record<string, boolean>;
  /** 물음을 펼친 카드의 높이. 글이 차지하는 높이는 그려 봐야 알아서 앱이 재서 알려 준다. */
  heights: Record<string, number>;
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
/** about: 카드의 둘째 줄. 도는 중이면 걸린 시간, 끝났으면 결과, 아직이면 할 일. */
interface Item extends Row { about: string; selected: boolean; dim: boolean; fresh: boolean }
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
/**
 * 고른 태스크. 위에는 지금 어떤지(status)와 결과나 할 일(top), 그 아래에는 한 일(task.ts가 따로 보낸다), 맨 아래에는
 * 누르면 펼쳐지는 줄(folds)이 있다.
 */
interface Detail {
  row: Row; status: string;
  top: { blocks: Block[]; error: boolean }[];
  folds: Fold[];
  /** 앱에서 맡긴 일이 실패했을 때 리드에게 시킬 수 있다. */
  mend: boolean;
}
interface Fold { title: string; hint: string; mono?: boolean; blocks?: Block[]; rows?: Row[]; said?: Said[] }

/** 앱에서 맡긴 일의 리드와 나눈 말. */
interface Request {
  /** 쓰던 말을 일마다 따로 두려고 앱이 쓰는 이름 */
  key: string; agent: Mark; talk: { mine: boolean; text: Block[]; failed: boolean }[];
  /** 접어 두었을 때 보일 한 줄: 하는 일이나 마지막으로 한 말 */
  line: string;
  /** 나눈 말이 다 보이는 대화 탭에서 그 끝에 적을, 지금 하는 일 */
  doing?: string;
  working: boolean; failed: boolean;
  /** 사용자가 누를 것. begin: 계획대로 시작. read: 새로 쓴 스킬(draft) 읽기 */
  action?: "stop" | "resume" | "begin" | "read";
  draft?: string;
  /** 따로 고친 것을 사용자가 넣을 수 있다. clash: 사용자도 고쳐서 넣지 못한 파일을 알리는 말. */
  take?: { clash?: string };
}

export interface Home { id?: string; name: string }

export interface Scene {
  title: string; caption: string; message?: string;
  /** 속한 프로젝트. 아무 데도 속하지 않으면 id가 없고 폴더 이름이다. 아직 연 일이 없으면 없다. */
  home?: Home;
  /** 앱에서 맡긴 일이면 그 요청과 리드. 계획이 생기기 전에는 이것만 보인다. */
  request?: Request;
  /** 앱 밖에서 하던 일이면 여기서 이어 할 길. 지난 실행이면 없다. */
  join?: Join;
  /** 보고 있는 계획. 바뀌면 앱은 스크롤을 처음으로 되돌린다. */
  plan: string;
  map?: {
    stats: { value: string; name: string; failed: boolean }[];
    width: number; height: number; direction: Direction;
    /** live: 도는 작업으로 간다. next: 아직 하지 않은 작업으로 간다. hot, dim: 고른 작업과 이어졌는지. */
    edges: { d: string; tone: "plain" | "live" | "next" | "hot" | "dim" }[];
    cells: { x: number; y: number; width: number; height: number; item?: Item; table?: Table; ask?: string }[];
    /** 아직 시작하지 않은 계획 */
    draft: boolean;
    /** 사용자가 답할 것. 카드에 자리가 있으면 그 칸(cells의 ask)에, 없으면 아래쪽에 보인다. */
    asks: Ask[]; messages: Said[]; detail?: Detail;
  };
}

const markOf = (node: MapNode, provider: Provider | undefined): Mark => provider
  ? { logo: provider.logo, label: `${kindLabel(node)} · ${provider.label}` }
  : { icon: icons[node.kind], label: kindLabel(node) };

function rowOf(n: Task, now: number): Row {
  const status = statusIcon(n);
  return {
    id: n.id, title: n.title ?? n.id, mono: !n.title,
    tone: status.phase, look: status.look, icon: icons[status.phase === "user" ? "ask" : status.icon],
    mark: markOf(n, providerOf(agentOf(n))), by: agentName(n),
    // 표의 좁은 칸에도 들어가게 짧게. 무엇을 답할지는 물음에 있다.
    note: status.phase === "user" ? "needs you" : noteOf(n, now),
  };
}

const written = (n: MapNode, text: string) => (n.kind === "run" ? plain(text) : blocksOf(text));

/** 앱 밖에서 하던 일. 여기서 말을 쓰면 리드를 붙여 이어 한다. held: 다른 곳에서 아직 돌고 있어 먼저 가져오겠다고 해야 한다. */
interface Join { key: string; held?: { mark: Mark; line: string } }
function joinOf(source: MapData, key: string): Join | undefined {
  if (source.past) return undefined;
  if (source.state !== "working") return { key };
  const busy = source.nodes.filter((n) => n.phase === "working");
  const provider = busy.map((n) => providerOf(agentOf(n))).find(Boolean);
  return { key, held: { mark: provider ? { logo: provider.logo, label: provider.label } : { icon: icons.agent, label: "Agent" }, line: oneLine(`Running outside this app: ${busy.map((n) => n.title ?? n.id).join(", ")}`) } };
}

/** 보고 있는 일의 리드. */
export interface LeadHere extends Lead {
  halt?: Halt; run?: RunState; draft?: string;
  /** 따로 고친 것이 지금 어디에 있는가. ready: 고치는 일이 쉬고 있어 넣을 수 있다. */
  where?: Whereabouts;
  ready?: boolean;
  /** 사용자도 고쳐서 넣지 못한 파일 */
  clashes?: string[];
}

function requestOf(lead: LeadHere, tasks: number): Request {
  const { logo, label } = providerOf(lead.agent)!;
  const working = lead.state === "working";
  const said = lead.said && oneLine(lead.said);
  const doing = lead.setup ? `Setting up: ${lead.setup}`
    : lead.halt === "stalled" ? "Stopped before finishing"
    : lead.makes && !tasks ? (working ? "Writing the skill" : lead.halt === "draft" ? "The skill is ready to read. No agent uses it until you save it." : lead.state === "failed" ? "Stopped with an error" : "Finished")
    : !tasks ? (working ? "Planning the work" : lead.state === "failed" ? "Stopped with an error" : "Finished without a plan")
    : working ? "Working on it"
    : lead.halt === "review" ? `Split into ${tasks} tasks. Nothing has changed yet.`
    : lead.state === "failed" ? "Stopped with an error" : undefined;
  return {
    key: lead.id, agent: { logo, label }, working, failed: lead.state === "failed",
    // 리드가 오류로 멈췄으면 마지막 말이 그 오류다.
    talk: lead.talk.map(({ mine, text, failed }, i, { length }) => ({ mine, text: blocksOf(text), failed: failed || (lead.state === "failed" && !mine && i === length - 1) })),
    doing,
    line: (tasks && !lead.setup && lead.halt !== "stalled" && said) || (doing ?? "Finished"),
    action: working ? "stop" : lead.halt === "draft" ? "read" : lead.halt === "review" ? "begin" : lead.halt || lead.state === "failed" ? "resume" : undefined, draft: lead.draft,
    ...(lead.ready && lead.where?.at === "copy" ? { take: lead.clashes?.length ? { clash: clashOf(lead.clashes) } : {} } : {}),
  };
}

const clashOf = ([first, ...rest]: string[]) => `You also changed ${first}${rest.length ? ` and ${rest.length} more` : ""} in your folder, so nothing was applied.`;

/** 따로 고치는 일이면, 고친 것이 어디에 있는지. */
function whereabouts({ trees, where, ready }: LeadHere): string | undefined {
  if (!trees?.length) return undefined;
  if (!ready) return "In a separate copy";
  return where && { copy: "Not in your folder yet", folder: "In your folder", branch: `On branch ${where.at === "branch" && where.name}` }[where.at];
}

const CARD_W = 204;
/** 카드에서 제목이 쓰는 폭: 양쪽의 그림과 여백을 뺀다 (graph.rs의 card). */
const CARD_TITLE_W = CARD_W - 78;
const ASK_W = 320;
/** 재기 전의 어림. 한 번 그리면 잰 높이로 바뀐다. */
const ASK_H = 280;

/** 칸의 크기. 물음이 있는 카드는 그 자리에서 답할 수 있게 펼친다. 표는 지도 화면과 같다. */
function cellOf(unit: Unit, look: Look, keep: string | null, askOf: (n: MapNode) => string | undefined): Cell & { ask?: string } {
  const cell = sizeUnit(unit, !!look.unfolded[unit.id], keep);
  if (unit.rows.length > 1) return cell;
  const n = unit.rows[0]![0]!;
  const ask = askOf(n);
  if (ask) return { ...cell, ask, width: ASK_W, height: look.heights[ask] ?? ASK_H };
  return { ...cell, width: CARD_W, height: textWidth(n.title ?? n.id, 13) > CARD_TITLE_W ? 71 : 54 };
}

/** 결과에서 한 줄. 명령은 종료 코드 말고 마지막에 찍은 말이다. */
const resultOf = (n: MapNode) => oneLine(headlineOf(n.kind, n.summary) ?? "") || undefined;

function aboutOf(n: Task, now: number): string {
  const phase = phaseIn(n);
  if (n.asking || phase === "working" || phase === "user") return noteOf(n, now);
  if (phase === "done" || phase === "failed") return resultOf(n) ?? noteOf(n, now);
  return phase === "blocked" ? shortStatus(n) : oneLine(n.text);
}

/** 지도 화면의 App과 같은 순서로 고른다: 이름 정리 → 보일 작업 → 막힌 까닭 → 강조. */
export function sceneOf(source: MapData | null, controls: Controls, look: Look, lead?: LeadHere, home?: Home): Scene {
  const tasks = source?.nodes.filter((n) => n.status !== "removed").length ?? 0;
  const head = {
    title: oneLine(source?.title ?? lead?.text ?? runName(source ?? {}, controls.cwd)),
    home, message: controls.message, request: lead && requestOf(lead, tasks),
    join: lead || !source ? undefined : joinOf(source, `${controls.cwd ?? ""}\0${source.graph ?? ""}`),
    plan: `${controls.cwd ?? ""}\0${source?.graph ?? ""}\0${source?.planId ?? source?.startedAt ?? ""}`,
  };
  if (!source) return { ...head, caption: (lead && whereabouts(lead)) ?? "" };

  const data = withQuestions(withTaskLabels(source));
  const now = data.duration;
  const nodes: Task[] = data.nodes.filter((n) => n.status !== "removed");
  const row = (n: Task) => rowOf(n, now);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const blocked = blockingPaths(nodes.map((n) => ({ ...n, phase: phaseIn(n) })));
  const selected = selectionIn(nodes, look.picked);
  const path = selected ? highlight(nodes, selected.id, blocked, false) : null;
  const summary = summaryOf(data);
  const draft = lead?.halt === "review";

  const asks = asksOf(data, byId, row);
  const askOf = (n: MapNode) => asks.find((ask) => ask.id === n.id)?.key;
  const cells = unitsOf(nodes).map((u) => cellOf(u, look, selected?.id ?? null, askOf));
  const [right, down] = [layoutFor(cells, "right"), layoutFor(cells, "down")];
  const direction = pickDirection(look.width, right, down, look.shown?.width === look.width ? look.shown.direction : undefined);
  const lay = direction === "right" ? right : down;
  const cellOfTask = new Map(cells.flatMap((c) => c.rows.flat().map((n) => [n.id, c] as const)));
  const hot = new Set<string>();
  if (path) for (const n of nodes) for (const dep of n.needs) if (path.hot(dep, n.id)) hot.add(`${cellOfTask.get(dep)?.id}>${cellOfTask.get(n.id)?.id}`);
  const byCell = new Map(cells.map((c) => [c.id, c.rows.flat() as Task[]]));
  const toneOf = (to: string) => {
    const phases = byCell.get(to)!.map((n) => (n.asking ? "user" : phaseIn(n)));
    return phases.includes("working") ? "live" as const : phases.every((p) => p === "pending" || draft) ? "next" as const : "plain" as const;
  };
  const edges = lay.edges.map(({ from, to, d }) => ({ d, tone: !path ? toneOf(to) : hot.has(`${from}>${to}`) ? "hot" as const : "dim" as const }));
  // 강조한 선을 마지막에 그려 다른 선에 가리지 않게 한다.
  const front = (tone: string) => Number(tone === "hot" || tone === "live");

  const added = latestAddition(data);
  const fresh = (n: MapNode) => added > 0 && n.origin === added;
  const item = (n: Task): Item => ({
    ...row(n), ...(draft ? { tone: "pending", look: "pending", icon: icons.pending } : {}),
    about: aboutOf(n, now), selected: n.id === selected?.id, dim: !!path && !path.visible.has(n.id), fresh: fresh(n),
  });

  return {
    ...head,
    caption: [
      data.past && `Planned ${new Date(data.startedAt).toLocaleString()}`,
      draft ? `${summary.total} tasks, not started` : `${summary.outcome}${summary.done} / ${summary.total} completed`,
      lead && whereabouts(lead),
    ].filter(Boolean).join(" · "),
    map: {
      stats: draft ? [] : summary.stats.map(([value, name, tone]) => ({ value, name, failed: tone === "fail" })),
      width: lay.width, height: lay.height, direction, draft,
      edges: edges.sort((a, b) => front(a.tone) - front(b.tone)),
      cells: cells.map((c) => {
        const { x, y, width, height } = lay.boxes.get(c.id)!;
        const box = { x, y, width: Math.min(width, c.width), height };
        return c.rows.length > 1 ? { ...box, table: tableOf(c, item, fresh, !!look.unfolded[c.id]) } : { ...box, item: item(c.rows[0]![0]!), ask: c.ask };
      }),
      asks,
      messages: [...(data.messages ?? [])].reverse().filter((m) => !forUser(m)).map((m) => saidOf(m, data)),
      detail: selected ? detailOf(selected, data, nodes, blocked, row, lead) : undefined,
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
  const basis = (n: MapNode | undefined) => (n?.needs ?? []).flatMap((id) => byId.get(id) ?? []).map((b) => ({ row: row(b), summary: resultOf(b) }));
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

/** 제목 아래 한 줄: 누가 얼마나 하고 있나, 어떻게 끝났나. */
function statusOf(n: Task, now: number): string {
  const phase = phaseIn(n);
  const time = took(n, now);
  const who = providerOf(agentOf(n))?.label ?? executor(n);
  const tries = triesOf(n);
  const running = () => (who ? `${who} working for ${time ?? "a moment"}` : `Running for ${time ?? "a moment"}`);
  const text = n.asking || !["working", "done", "failed"].includes(phase) ? statusLabel(n)
    : phase === "working" ? running()
    : phase === "failed" ? (time ? `Failed after ${time}` : "Failed")
    : n.status === "succeeded" ? (time ? `Done in ${time}` : "Done")
    : n.status === "cached" ? "Used an earlier result" : shortStatus(n);
  const line = text.charAt(0).toUpperCase() + text.slice(1);
  return tries > 1 ? `${line} · try ${tries}` : line;
}

function detailOf(n: Task, data: MapData, nodes: Task[], blocked: Map<string, Set<string>>, row: (n: Task) => Row, lead?: LeadHere): Detail {
  const phase = phaseIn(n);
  const ended = phase === "done" || phase === "failed";
  const waiting = !ended && phase !== "working";
  const work = written(n, n.text);
  const top: Detail["top"] = [];
  // 명령의 요약은 로그에서 뽑은 것이라 로그로 보인다.
  if (ended && n.summary && n.kind !== "run") top.push({ blocks: written(n, n.summary), error: phase === "failed" });
  // 아직 시작하지 않았으면 할 일이 곧 내용이다.
  if (waiting) top.push({ blocks: work, error: false });

  const folds: Fold[] = [];
  const links = (title: string, list: Task[]) => {
    if (list.length) folds.push({ title, hint: list.map((o) => o.title ?? o.id).join(", "), rows: list.map(row) });
  };
  if (!waiting) folds.push({ title: n.kind === "agent" ? "Instructions" : n.kind === "approval" ? "Question" : "Command", hint: oneLine(n.text), mono: n.kind === "run", blocks: work });
  if (n.result !== undefined) folds.push({ title: "Result data", hint: JSON.stringify(n.result), mono: true, blocks: plain(JSON.stringify(n.result, null, 2)) });
  if (n.outputs?.length) folds.push({ title: "Output files", hint: n.outputs.join(", "), mono: true, blocks: plain(n.outputs.join("\n")) });
  const tries = n.segments.filter((s) => s.kind !== "wait");
  if (tries.length > 1) folds.push({ title: "Attempts", hint: `${tries.length} so far`, blocks: tries.map((s) => triedOf(n, s, data.duration)) });
  const messages = (data.messages ?? []).filter((m) => involves(m, n.id) && !forUser(m)).map((m) => saidOf(m, data));
  if (messages.length) folds.push({ title: "Messages", hint: messages.length === 1 ? "1 message" : `${messages.length} messages`, said: messages });
  const roots = blocked.get(n.id);
  const stopped = nodes.filter((o) => blocked.get(o.id)?.has(n.id));
  links("Blocked by", nodes.filter((o) => roots?.has(o.id)));
  links("Waiting on this", stopped);
  links("Before this", nodes.filter((o) => n.needs.includes(o.id) && !roots?.has(o.id)));
  links("After this", nodes.filter((o) => o.needs.includes(n.id) && !stopped.includes(o)));
  const about = [
    showTaskId(n) && `ID · ${n.id}`, kindLabel(n), executor(n) && `Worker · ${executor(n)}`, phase !== "member" && memberRoute(n), runnerLabel(n), skillsLabel(n),
    n.answeredBy && (n.answeredBy === "user" ? "You answered here" : "Recorded by the lead"),
    n.optional && "Optional", n.origin > 0 && `Added by edit ${n.origin}`,
  ].filter((text) => typeof text === "string" && text !== "") as string[];
  folds.push({ title: "Details", hint: about.join(", "), blocks: about.map((text) => ({ kind: "text", runs: [{ text }] })) });
  return { row: row(n), status: statusOf(n, data.duration), top, folds, mend: phase === "failed" && !!lead && !data.past };
}

/** 지난 시도 한 줄: 어떻게 됐나, 얼마나 걸렸나, 왜 실패했나. */
function triedOf(n: MapNode, s: MapNode["segments"][number], now: number): Block {
  const why = s.status === "succeeded" ? undefined : headlineOf(n.kind, s.summary);
  const rest = [secs((s.end ?? now) - s.start), s.costUsd && `$${s.costUsd.toFixed(2)}`, why && oneLine(why)].filter(Boolean).join(" · ");
  return { kind: "text", runs: [{ text: s.status, bold: true }, { text: `  ${rest}` }] };
}
