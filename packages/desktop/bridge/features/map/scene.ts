/**
 * 앱이 그대로 그릴 화면 한 장. 무엇을 어디에 어떤 말로 보일지는 모두 여기서 정하고, Rust 쪽은 그리기만 한다.
 * 배치, 묶음, 단계, 문구는 지도 화면(packages/ui/app)의 함수를 그대로 쓴다: 앱이 같은 규칙을 다시 만들지 않는다.
 */
import type { MapData, MapMessage, MapNode, MapParty, RunState } from "@mshr/core";
import { headlineOf } from "@mshr/core/headline";
import { blockingPaths } from "@mshr/core/phase";
import { involves } from "../../../../ui/app/crew.js";
import {
  agentName, agentOf, askNews, executor, forUser, kindLabel, latestAddition, memberRoute, noteOf, oneLine, partyName, phaseIn, resultOf, runName, runnerLabel, secs, skillsLabel,
  selectionIn, shortStatus, showTaskId, statusLabel, took, triesOf, type Controls, type Selection, type Task, withQuestions, withTaskLabels, workerName,
} from "../../../../ui/app/format.js";
import { highlight, layoutFor, pickDirection, toneTo } from "../../../../ui/app/graph.js";
import { unitsOf, type Unit } from "../../../../ui/app/groups.js";
import { summaryOf } from "../../../../ui/app/header.js";
import { columnProvider, paths as icons, statusIcon } from "../../../../ui/app/icons.js";
import { keptLayout, type Direction } from "../../../../ui/app/layout.js";
import type { Phase } from "../../../../ui/app/phase.js";
import { providerOf, type Provider } from "../../../../ui/app/providers.js";
import { locale } from "../../../../ui/app/words.js";
import { picksOf } from "../../../../ui/app/reply.js";
import { cardSize, reasonOf, sizeUnit, type Cell } from "../../../../ui/app/size.js";
import { tickLabel } from "../../../../ui/app/timeline.js";
import { blocksOf, plain, type Block } from "../../lib/blocks.js";
import { isLoose } from "@mshr/project";
import type { Lead } from "../../entities/lead/leads.js";
import { toolName } from "../../entities/agent/tool-name.js";
import { dollars, raisesOf } from "../../entities/work/cost.js";
import { pullsOf, waits } from "../../entities/work/pulls.js";
import { brokenIn, isStoppable, type Halt, type Whereabouts } from "../../entities/work/state.js";
import { nameOf } from "../../entities/work/title.js";
import { say } from "../../lib/words.js";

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
export interface Row {
  id: string; title: string; mono: boolean;
  tone: Phase; look: string; icon: string;
  mark: Mark; by?: string; note: string;
}
/** about: 큰 카드의 둘째 줄. 도는 중이면 걸린 시간, 실패했으면 까닭. */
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
  key: string; kind: "answer" | "approval" | "tool"; id?: string; who: Party;
  question: Block[]; context: Block[];
  /** pick: 고르면 질문에는 답장 칸에 들어갈 글, 승인 물음에는 choice로 보낼 값. */
  options: { text: string; pick: string; recommended: boolean }[];
  basis: { row: Row; summary?: string }[];
  /** kind가 tool일 때, 에이전트가 쓰려는 연결된 도구와 거기에 넘길 것. lasting: 속한 프로젝트가 있어, 거기서 계속 허락할 수 있다. */
  tool?: { service: string; name: string; given: { name: string; value: string }[]; lasting: boolean };
}
/**
 * 고른 태스크. 위에는 지금 어떤지(status)와 결과나 할 일(top), 그 아래에는 한 일(task.ts가 따로 보낸다), 맨 아래에는
 * 누르면 펼쳐지는 줄(folds)이 있다.
 */
interface Detail {
  row: Row; status: string;
  top: { blocks: Block[]; error: boolean }[];
  folds: Fold[];
  /** 앱에서 맡긴 일이면 여기서 이 태스크만 할 수 있는 것. stop: 멈추기. again: 그대로 다시 돌리기. fix: 실패한 것을 리드에게 고치게 하기 */
  acts: { stop: boolean; again: boolean; fix: boolean };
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
  /** 리드나 태스크가 돌고 있어 멈출 수 있다. */
  stops: boolean;
  /** 사용자가 누를 것. begin: 계획대로 시작. read: 새로 쓴 스킬(draft) 읽기. mend: 실패한 태스크(broken)를 고치거나 다시 돌리기. raise: 닿은 비용 상한을 raises 가운데 하나로 올리기 */
  action?: "stop" | "resume" | "begin" | "read" | "mend" | "raise";
  raises?: number[];
  broken?: string[];
  /** 지도가 생기기 전에 리드가 물은 것. 지도가 있으면 거기(Scene.map.asks)에 있다. */
  asks?: Ask[];
  /** broken 가운데 리드가 고칠 것이 있다. 사용자가 멈춘 것뿐이면 없다. */
  fix?: true;
  draft?: string;
  /** 일이 다 끝났으면, 마지막 보고와 통과한 명령(테스트 등) 가운데 마지막 몇 개 */
  report?: { text: Block[]; checks: { id: string; title: string }[] };
  /** 따로 고친 것을 사용자가 넣을 수 있다. clash: 사용자도 고쳐서 넣지 못한 파일을 알리는 말. */
  take?: { clash?: string; pull?: string };
  /** 폴더 없이 맡긴 일이라, 결과를 사용자가 고른 곳에 저장한다. */
  keep?: true;
  /** 만든 브랜치를 아직 올리지 않았다. */
  waits?: true;
  /** 올린 풀 리퀘스트 */
  pulls?: { label: string; url: string }[];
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
    /** big: 지금 볼 것이 있는 카드. 제목 아래에 무엇을 하는지, 왜 실패했는지까지 보인다. 나머지는 제목 한 줄이다. */
    cells: { x: number; y: number; width: number; height: number; big?: true; item?: Item; table?: Table; ask?: string }[];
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
    tone: status.phase, look: status.look, icon: icons[status.icon],
    mark: markOf(n, providerOf(agentOf(n))), by: agentName(n),
    // 표의 좁은 칸에도 들어가게 짧게. 무엇을 답할지는 물음에 있다.
    note: status.phase === "user" ? say("needs you") : noteOf(n, now),
  };
}

/** 지도 밖에서 이 태스크들을 부를 때의 줄. 지도에서와 같은 이름과 그림이다. */
export function rowsOf(data: MapData, ids: string[]): Row[] {
  const rows = new Map(withTaskLabels(data).nodes.map((n) => [n.id, n] as const));
  return ids.flatMap((id) => { const n = rows.get(id); return n ? [rowOf(n, data.duration)] : []; });
}

const written = (n: MapNode, text: string) => (n.kind === "run" ? plain(text) : blocksOf(text));

/** 앱 밖에서 하던 일. 여기서 말을 쓰면 리드를 붙여 이어 한다. held: 다른 곳에서 아직 돌고 있어 먼저 가져오겠다고 해야 한다. */
interface Join { key: string; held?: { mark: Mark; line: string } }
function joinOf(source: MapData, key: string): Join | undefined {
  if (source.past) return undefined;
  if (source.state !== "working") return { key };
  const busy = source.nodes.filter((n) => n.phase === "working");
  const provider = busy.map((n) => providerOf(agentOf(n))).find(Boolean);
  return { key, held: { mark: provider ? { logo: provider.logo, label: provider.label } : { icon: icons.agent, label: say("Agent") }, line: oneLine(say("Running outside this app: {tasks}", { tasks: busy.map((n) => n.title ?? n.id).join(", ") })) } };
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

/** 보고 옆에 보일 명령의 수. 더 있으면 앞의 것부터 뺀다. */
const CHECKS_MAX = 3;

function requestOf(lead: LeadHere, nodes: MapNode[]): Request {
  const tasks = nodes.length;
  const broken = brokenIn(nodes, lead, lead.run);
  const { logo, label } = providerOf(lead.agent)!;
  const working = lead.state === "working";
  const pulls = pullsOf(lead.trees);
  const said = lead.said && oneLine(lead.said);
  const doing = lead.setup ? say("Setting up: {command}", { command: lead.setup })
    : lead.halt === "capped" ? say("Reached the cost limit of {limit}", { limit: dollars(lead.limit!) })
    : lead.halt === "stalled" ? say("Stopped before finishing")
    : lead.makes && !tasks ? (working ? say("Writing the skill") : lead.halt === "draft" ? say("The skill is ready to read. No agent uses it until you save it.") : lead.state === "failed" ? say("Stopped with an error") : say("Finished"))
    // 계획을 먼저 보기로 한 일이 아니면, 바로 답할지 계획을 세울지는 리드가 정한다.
    : !tasks && working ? (lead.review ? say("Planning the work") : say("Working on it"))
    : working ? say("Working on it")
    : lead.halt === "review" ? say("Split into {n} tasks. Nothing has changed yet.", { n: tasks })
    : lead.state === "failed" ? say("Stopped with an error")
    : broken[0] ? [broken[0].title ?? broken[0].id, resultOf(broken[0])].filter(Boolean).join(": ") : undefined;
  return {
    key: lead.id, agent: { logo, label }, working, failed: lead.state === "failed", stops: isStoppable(lead, nodes),
    // 리드가 오류로 멈췄으면 마지막 말이 그 오류다.
    talk: lead.talk().map(({ mine, text, failed }, i, { length }) => ({ mine, text: blocksOf(text), failed: failed || (lead.state === "failed" && !mine && i === length - 1) })),
    doing,
    line: ((tasks || (lead.state === "done" && !lead.makes)) && !lead.setup && lead.halt !== "stalled" && lead.halt !== "capped" && !broken.length && said) || (doing ?? say("Finished")),
    action: working ? "stop" : lead.halt === "capped" ? "raise" : lead.halt === "draft" ? "read" : lead.halt === "review" ? "begin" : (lead.halt && lead.halt !== "tool") || lead.state === "failed" ? "resume" : broken.length ? "mend" : undefined, draft: lead.draft,
    ...(lead.halt === "capped" ? { raises: raisesOf(lead.limit!, lead.spent!) } : {}),
    ...(broken.length ? { broken: broken.map((n) => n.id), ...(broken.some((n) => !n.stopped) ? { fix: true as const } : {}) } : {}),
    ...(tasks && lead.said && lead.state === "done" && lead.run === "done" && !lead.halt ? { report: { text: blocksOf(lead.said), checks: nodes.filter((n) => n.kind === "run" && phaseIn(n) === "done").slice(-CHECKS_MAX).map((n) => ({ id: n.id, title: n.title ?? n.id })) } } : {}),
    ...(lead.ready && lead.where?.at === "copy" ? { take: { ...(lead.clashes?.length ? { clash: clashOf(lead.clashes) } : {}), ...(pulls.length ? { pull: pulls.map(({ label }) => label).join(", ") } : {}) } } : {}),
    ...(lead.ready && isLoose(lead) ? { keep: true } : {}),
    ...(lead.ready && lead.where?.at === "branch" && lead.trees?.some(waits) ? { waits: true } : {}),
    ...(pulls.length ? { pulls } : {}),
  };
}

const clashOf = ([first, ...rest]: string[]) => rest.length
  ? say("You also changed {file} and {n} more in your folder, so nothing was applied.", { file: first!, n: rest.length })
  : say("You also changed {file} in your folder, so nothing was applied.", { file: first! });

/** 비용 상한을 정한 일이면, 그 가운데 얼마를 썼는지. 도는 차례의 비용은 끝나야 안다. */
const costOf = ({ limit, spent, state }: LeadHere) => limit === undefined ? undefined
  : state === "working" ? say("Cost limit {limit}", { limit: dollars(limit) })
  : say("{spent} of {limit} used", { spent: dollars(spent!), limit: dollars(limit) });

/** 따로 고치는 일이면, 고친 것이 어디에 있는지. */
function whereabouts({ trees, where, ready }: LeadHere): string | undefined {
  if (!trees?.length) return undefined;
  if (!ready) return say("In a worktree");
  if (!where) return undefined;
  return where.at === "branch" ? say("On branch {name}", { name: where.name }) : where.at === "copy" ? say("Not in your folder yet") : say("In your folder");
}

const ASK_W = 320;
/** 도구에 넘길 것까지 보이는 물음의 너비 */
const TOOL_W = 396;
/** 재기 전의 어림. 한 번 그리면 잰 높이로 바뀐다. */
const ASK_H = 280;

/** 칸의 크기는 지도 화면과 같다. 물음이 있는 카드만 그 자리에서 답할 수 있게 펼치고, 시작하지 않은 계획은 모두 한 줄로 둔다. */
function cellOf(unit: Unit, look: Look, keep: string | null, askOf: (n: MapNode) => Ask | undefined, draft: boolean): Cell & { ask?: string } {
  const cell = sizeUnit(unit, !!look.unfolded[unit.id], keep);
  if (unit.rows.length > 1) return cell;
  const n = unit.rows[0]![0]!;
  const ask = askOf(n);
  if (ask) return { ...cell, big: undefined, ask: ask.key, width: ask.kind === "tool" ? TOOL_W : ASK_W, height: look.heights[ask.key] ?? ASK_H };
  return draft ? { ...cell, big: undefined, ...cardSize(n, true) } : cell;
}

/** 앱은 지도를 하나씩만 보인다. */
const layouts = { right: keptLayout(), down: keptLayout() };

/** 멈춘 태스크에는 할 말을 남긴 에이전트가 없어, msh가 리드에게 하는 말이 요약에 있다. 사용자에게는 사용자의 말로 한다. */
const inUserWords = (data: MapData): MapData => ({
  ...data, nodes: data.nodes.map((n) => (n.stopped ? { ...n, summary: n.stopped === "user" ? say("You stopped this task.") : say("The lead stopped this task.") } : n)),
});

/** 지도 화면의 App과 같은 순서로 고른다: 이름 정리 → 보일 작업 → 막힌 까닭 → 강조. */
export function sceneOf(read: MapData | null, controls: Controls, look: Look, lead?: LeadHere, home?: Home, named?: string): Scene {
  const source = read && inUserWords(read);
  const tasks = source?.nodes.filter((n) => n.status !== "removed") ?? [];
  const head = {
    title: oneLine(nameOf({ title: named, text: lead?.text ?? "" }, source?.title) || runName(source ?? {}, controls.cwd)),
    home, message: controls.message, request: lead && requestOf(lead, tasks),
    join: lead || !source ? undefined : joinOf(source, `${controls.cwd ?? ""}\0${source.graph ?? ""}`),
    plan: `${controls.cwd ?? ""}\0${source?.graph ?? ""}\0${source?.planId ?? source?.startedAt ?? ""}`,
  };
  const uses = (nodes: Map<string, Task>) => (lead?.asking ? usesOf(lead, nodes, !!home?.id) : []);
  if (!source) return { ...head, ...(head.request && lead?.asking ? { request: { ...head.request, asks: uses(new Map()) } } : {}), caption: lead ? [whereabouts(lead), costOf(lead)].filter(Boolean).join(" · ") : "" };

  const data = withQuestions(withTaskLabels(source));
  const now = data.duration;
  const nodes: Task[] = data.nodes.filter((n) => n.status !== "removed");
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const using = uses(byId);
  /** 도구를 쓰려고 답을 기다리는 태스크는 도는 중이라도 사용자가 볼 것이다. */
  const row = (n: Task): Row => (using.some(({ id }) => id === n.id) ? { ...rowOf(n, now), tone: "user", look: "waiting", icon: icons.ask, note: say("needs you") } : rowOf(n, now));
  const blocked = blockingPaths(nodes.map((n) => ({ ...n, phase: phaseIn(n) })));
  const selected = selectionIn(nodes, look.picked);
  const path = selected ? highlight(nodes, selected.id, blocked, false) : null;
  const summary = summaryOf(data);
  const draft = lead?.halt === "review";

  const asks = [...asksOf(data, byId, row), ...using];
  const askOf = (n: MapNode) => asks.find((ask) => ask.id === n.id);
  const cells = unitsOf(nodes).map((u) => cellOf(u, look, selected?.id ?? null, askOf, draft));
  const [right, down] = [layoutFor(cells, "right", layouts.right), layoutFor(cells, "down", layouts.down)];
  const direction = pickDirection(look.width, right, down, look.shown?.width === look.width ? look.shown.direction : undefined);
  const lay = direction === "right" ? right : down;
  const cellOfTask = new Map(cells.flatMap((c) => c.rows.flat().map((n) => [n.id, c] as const)));
  const hot = new Set<string>();
  if (path) for (const n of nodes) for (const dep of n.needs) if (path.hot(dep, n.id)) hot.add(`${cellOfTask.get(dep)?.id}>${cellOfTask.get(n.id)?.id}`);
  const byCell = new Map(cells.map((c) => [c.id, c.rows.flat() as Task[]]));
  const toneOf = (to: string) => (draft ? "next" as const : toneTo(byCell.get(to)!));
  const edges = lay.edges.map(({ from, to, d }) => ({ d, tone: !path ? toneOf(to) : hot.has(`${from}>${to}`) ? "hot" as const : "dim" as const }));
  // 강조한 선을 마지막에 그려 다른 선에 가리지 않게 한다.
  const front = (tone: string) => Number(tone === "hot" || tone === "live");

  const added = latestAddition(data);
  const fresh = (n: MapNode) => added > 0 && n.origin === added;
  const item = (n: Task): Item => ({
    ...row(n), ...(draft ? { tone: "pending", look: "pending", icon: icons.pending } : {}),
    about: reasonOf(n) ?? noteOf(n, now), selected: n.id === selected?.id, dim: !!path && !path.visible.has(n.id), fresh: fresh(n),
  });

  return {
    ...head,
    caption: [
      data.past && say("Planned {time}", { time: new Date(data.startedAt).toLocaleString(locale) }),
      draft ? say("{n} tasks, not started", { n: summary.total }) : `${lead?.state === "working" ? "" : summary.outcome}${say("{done} / {total} completed", { done: summary.done, total: summary.total })}`,
      lead && whereabouts(lead), lead && costOf(lead),
    ].filter(Boolean).join(" · "),
    map: {
      stats: draft ? [] : summary.stats.map(([value, name, tone]) => ({ value, name, failed: tone === "fail" })),
      width: lay.width, height: lay.height, direction, draft,
      edges: edges.sort((a, b) => front(a.tone) - front(b.tone)),
      cells: cells.map((c) => {
        const { x, y, width, height } = lay.boxes.get(c.id)!;
        const box = { x, y, width: Math.min(width, c.width), height };
        return c.rows.length > 1 ? { ...box, table: tableOf(c, item, fresh, !!look.unfolded[c.id]) } : { ...box, big: c.big, item: item(c.rows[0]![0]!), ask: c.ask };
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
  const { length: n } = rows;
  const kind = rows[0]![0]!.kind;
  const name = rows[0]!.length > 1 ? say("{n} parallel branches", { n }) : kind === "agent" ? say("{n} parallel agents", { n }) : kind === "approval" ? say("{n} parallel approvals", { n }) : say("{n} parallel tasks", { n });
  const hidden = rows.length - c.shown.length;
  return {
    id: c.id, name, labeled: !!labels, count: rows.length, fresh: allNew,
    labelWidth: c.labelWidth, columnWidths: c.columnWidths,
    columns: labels ? labels.columns.map((label, i) => {
      const column = rows.map((r) => r[i]!);
      return { label, mark: markOf(column[0]!, columnProvider(column)) };
    }) : [],
    rows: c.shown.map((i) => ({ label: labels?.rows[i], fresh: !allNew && isNew[i]!, items: rows[i]!.map(item) })),
    ...((open ? c.finished : hidden) > 0 ? { fold: { open, label: open ? say("Hide finished") : say("Show {n} finished", { n: hidden }) } } : {}),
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
    when: ended ? tickLabel(m.t) : say("{time} ago", { time: tickLabel(Math.max(0, data.duration - m.t)) }),
    text: blocksOf(m.text), answer: m.answer && blocksOf(m.answer.text),
    note: m.waitingOn ? say("Waiting for {name}", { name: partyName(m.waitingOn, data) }) : m.closed ? say("Closed without an answer") : undefined,
  };
}

function asksOf(data: MapData, byId: Map<string, Task>, row: (n: Task) => Row): Ask[] {
  const basis = (n: MapNode | undefined) => (n?.needs ?? []).flatMap((id) => byId.get(id) ?? []).map((b) => ({ row: row(b), summary: resultOf(b) }));
  const asked = (data.messages ?? []).filter(forUser).map((m): Ask => {
    const who = partyOf(m.from, data);
    const picks = picksOf(m.options ?? []);
    return {
      key: m.id, kind: "answer", id: who.id, who, question: blocksOf(m.text), context: m.context ? blocksOf(m.context) : [],
      options: (m.options ?? []).map((text, i) => ({ text: oneLine(text), pick: picks[i]!, recommended: i === m.recommended })),
      basis: m.context ? [] : basis(byId.get(who.id ?? "")),
    };
  });
  const waiting = data.nodes.filter((n) => n.ask && phaseIn(n) === "user").map((n): Ask => ({
    key: n.ask!, kind: "approval", id: n.id, who: { name: n.title ?? say("Approval"), id: n.id, mark: markOf(n, undefined) }, question: blocksOf(n.text), context: askNews(n).flatMap((line) => blocksOf(line)),
    options: (n.options ?? []).map(({ value, text }) => ({ text: oneLine(text), pick: value, recommended: value === n.recommend })), basis: basis(n),
  }));
  return [...asked, ...waiting];
}

/** 넘길 것이 아주 길면 카드에 다 싣지 않는다. 잘랐으면 그렇다고 적는다. */
const [GIVEN_MAX, VALUE_MAX] = [30, 4000];
function givenOf(input: Record<string, unknown>): { name: string; value: string }[] {
  const all = Object.entries(input).map(([name, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value, null, typeof value === "object" ? 1 : 0);
    return { name, value: text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX)}… ${say("{n} more characters", { n: text.length - VALUE_MAX })}` : text };
  });
  const more = all.length - GIVEN_MAX;
  return more > 0 ? [...all.slice(0, GIVEN_MAX), { name: "…", value: say("{n} more values are not shown", { n: more }) }] : all;
}

/** 에이전트가 쓰려는 연결된 도구. 어느 태스크가 묻는지 알면 그 카드에서 답한다. */
function usesOf(lead: LeadHere, byId: Map<string, Task>, lasting: boolean): Ask[] {
  const { logo, label } = providerOf(lead.agent)!;
  return lead.asking!.map(({ id, tool, input, node }): Ask => {
    const task = byId.get(node ?? "");
    return {
      key: id, kind: "tool", id: task?.id, who: task ? { name: task.title ?? task.id, id: task.id, mark: markOf(task, providerOf(agentOf(task))) } : { name: label, mark: { logo, label } },
      question: blocksOf(say("Let the agent use this tool?")), context: [], options: [], basis: [],
      tool: { ...toolName(tool), given: givenOf(input), lasting },
    };
  });
}

/** 제목 아래 한 줄: 누가 얼마나 하고 있나, 어떻게 끝났나. */
function statusOf(n: Task, now: number): string {
  const phase = phaseIn(n);
  const time = took(n, now);
  const who = providerOf(agentOf(n))?.label ?? (executor(n) && workerName(executor(n)!));
  const tries = triesOf(n);
  const running = () => time ? (who ? say("{name} working for {time}", { name: who, time }) : say("Running for {time}", { time })) : who ? say("{name} just started", { name: who }) : say("Just started");
  const text = n.asking || !["working", "done", "failed"].includes(phase) ? statusLabel(n)
    : phase === "working" ? running()
    : n.stopped ? (time ? say("Stopped after {time}", { time }) : say("Stopped"))
    : phase === "failed" ? (time ? say("Failed after {time}", { time }) : say("Failed"))
    : n.status === "succeeded" ? (time ? say("Done in {time}", { time }) : say("Done"))
    : n.status === "cached" ? say("Used an earlier result") : shortStatus(n);
  const line = text.charAt(0).toUpperCase() + text.slice(1);
  return tries > 1 ? `${line} · ${say("try {n}", { n: tries })}` : line;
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
  if (!waiting) folds.push({ title: n.kind === "agent" ? say("Instructions") : n.kind === "approval" ? say("Question") : say("Command"), hint: oneLine(n.text), mono: n.kind === "run", blocks: work });
  if (n.result !== undefined) folds.push({ title: say("Result data"), hint: JSON.stringify(n.result), mono: true, blocks: plain(JSON.stringify(n.result, null, 2)) });
  if (n.outputs?.length) folds.push({ title: say("Output files"), hint: n.outputs.join(", "), mono: true, blocks: plain(n.outputs.join("\n")) });
  const tries = n.segments.filter((s) => s.kind !== "wait");
  if (tries.length > 1) folds.push({ title: say("Attempts"), hint: say("{n} so far", { n: tries.length }), blocks: tries.map((s) => triedOf(n, s, data.duration)) });
  const messages = (data.messages ?? []).filter((m) => involves(m, n.id) && !forUser(m)).map((m) => saidOf(m, data));
  if (messages.length) folds.push({ title: say("Messages"), hint: messages.length === 1 ? say("{n} message", { n: 1 }) : say("{n} messages", { n: messages.length }), said: messages });
  const roots = blocked.get(n.id);
  const stopped = nodes.filter((o) => blocked.get(o.id)?.has(n.id));
  links(say("Blocked by"), nodes.filter((o) => roots?.has(o.id)));
  links(say("Waiting on this"), stopped);
  links(say("Before this"), nodes.filter((o) => n.needs.includes(o.id) && !roots?.has(o.id)));
  links(say("After this"), nodes.filter((o) => o.needs.includes(n.id) && !stopped.includes(o)));
  const about = [
    showTaskId(n) && `ID · ${n.id}`, kindLabel(n), executor(n) && say("Worker · {name}", { name: workerName(executor(n)!) }), phase !== "member" && memberRoute(n), runnerLabel(n), skillsLabel(n),
    n.answeredBy && (n.answeredBy === "user" ? say("You answered here") : say("Recorded by the lead")),
    n.optional && say("Optional"), n.origin > 0 && say("Added by edit {n}", { n: n.origin }),
  ].filter((text) => typeof text === "string" && text !== "") as string[];
  folds.push({ title: say("Details"), hint: about.join(", "), blocks: about.map((text) => ({ kind: "text", runs: [{ text }] })) });
  return { row: row(n), status: statusOf(n, data.duration), top, folds, acts: actsOf(n, lead, data) };
}

/** 리드가 쉬는 동안 맡아 둔 것으로 적힌 태스크는 리드와 함께 멈췄으므로, 이 태스크만 멈출 것이 없다. */
function actsOf(n: Task, lead: LeadHere | undefined, data: MapData): Detail["acts"] {
  const phase = phaseIn(n);
  const live = !!lead && !data.past;
  return {
    stop: live && (n.status === "running" || (n.status === "claimed" && lead.state === "working")),
    again: live && !lead.capped && n.kind !== "approval" && (phase === "failed" || n.status === "succeeded" || n.status === "cached"),
    fix: live && phase === "failed" && !n.stopped,
  };
}

/** 지난 시도 한 줄: 어떻게 됐나, 얼마나 걸렸나, 왜 실패했나. */
function triedOf(n: MapNode, s: MapNode["segments"][number], now: number): Block {
  const why = s.status === "succeeded" ? undefined : headlineOf(n.kind, s.summary);
  const rest = [secs((s.end ?? now) - s.start), s.costUsd && `$${s.costUsd.toFixed(2)}`, why && oneLine(why)].filter(Boolean).join(" · ");
  return { kind: "text", runs: [{ text: say(s.status), bold: true }, { text: `  ${rest}` }] };
}
