import type { MapData, MapMessage, MapNode, MapParty, MapSegment } from "@mshr/core";
import type { MapReply } from "../src/contract.js";
import { headlineOf } from "@mshr/core/headline";
import { useEffect, useRef, useState } from "preact/hooks";
import { plainText } from "../src/markdown.js";
import { providerOf } from "./providers.js";
import { PHASE_SHORT, phaseOf, type Phase } from "./phase.js";
import { locale, say } from "./words.js";

/** 접힌 완료 목록에서는 숨은 행 대신 목록을 여는 제목에 포커스를 둔다. */
export function focusTask(row?: HTMLElement | null) {
  const summary = row?.closest("details:not([open])")?.querySelector("summary");
  const target = summary ?? row;
  target?.focus({ preventScroll: true });
  return target;
}

/** 화면을 띄운 쪽(MCP 앱)이 주는 조작. msh map HTML 한 장에는 없다. */
export interface Controls {
  live?: boolean;
  cwd?: string;
  /** 작업 목록으로 간다. 다른 실행을 고를 수 없는 화면(파일로 연 지도, msh map --serve)에는 없다. */
  onRuns?: () => void;
  onRefresh?: () => void;
  onSidePanel?: () => void;
  /** 채팅 안에서 펼친 지도를 다시 요약으로 접는다. */
  onLess?: () => void;
  /** 이 작업의 상세를 연 채로 시작한다 (채팅 안 요약에서 고른 작업). */
  start?: string;
  /** 사용자의 답을 기록한다. 없으면(파일로 연 지도) 화면에서 답할 수 없어 리드에게 답하라고 알린다. */
  onReply?: (reply: MapReply) => Promise<ReplyResult>;
  /** 글에 든 그림을 data: 주소로 읽는다. 읽지 못하면 undefined. */
  onImage?: (src: string) => Promise<string | undefined>;
  /** 링크를 여는 앱. 없으면 브라우저가 새 탭으로 연다. */
  onLink?: (url: string) => void;
  /** 그래프가 없거나 마지막 조회에 실패했을 때 보여 줄 말. 이때도 프로젝트 선택과 새로 고침은 남는다. */
  message?: string;
}

/** note: 화면에 남길 말. closed: 그 물음이 이미 닫혀 다시 보낼 수 없다. */
export interface ReplyResult { ok: boolean; closed?: boolean; note: string }

/** 옆 패널을 둘 자리가 없는 좁은 창. styles.css의 900px과 같다. */
export function useCompact() {
  const [compact, setCompact] = useState(() => window.innerWidth < 900);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 899px)");
    const update = () => setCompact(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return compact;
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
 * measure(): 알림을 기다리지 않고 지금 폭으로 다시 그린다. 알림은 다음 프레임에야 와서 그 사이에 입력이나 갱신이 끼어들 수 있다.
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
  const measure = () => { if (ref.current) setWidth(contentWidth(ref.current)); };
  return [ref, width, settled, measure] as const;
}

export const secs = (s: number) => s < 90 ? say("{s}s", { s: s.toLocaleString(locale ?? "en", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : s < 5400 ? say("{m}m {s}s", { m: Math.floor(s / 60), s: Math.round(s % 60) })
  : say("{h}h {m}m", { h: Math.floor(s / 3600), m: Math.round((s % 3600) / 60) });
/** 1분 30초를 넘으면 초를 뺀다. */
const minutes = (s: number) => s >= 90 && s < 3570 ? say("{m}m", { m: Math.round(s / 60) }) : secs(s);
export const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** each 등으로 표시 이름이 겹치면 두 줄에서 잘릴 수 있는 제목보다 ID를 먼저 보여 준다. */
export function withTaskLabels(data: MapData): MapData {
  const counts = new Map<string, number>();
  for (const n of data.nodes) {
    const name = n.title ?? n.id;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const nodes = data.nodes.map((n) => n.title && showTaskId(n) && counts.get(n.title)! > 1
    ? { ...n, title: `${n.id} · ${n.title}` }
    : n);
  return { ...data, nodes };
}

export const showTaskId = (n: MapNode) => !!n.title && n.title !== n.id && !n.title.startsWith(`${n.id} · `);

/** 화면이 그리는 작업: 답을 기다리느라 멈춘 작업에는 그 질문을 붙인다 (withQuestions). */
export type Task = MapNode & { asking?: { message: MapMessage; whom: string } };

/** 상태를 읽는 모든 곳(카드, 목록, 타임라인, 상세)이 같은 말을 하도록, 멈춘 작업에 질문을 붙여 둔다. */
export function withQuestions(data: MapData): MapData & { nodes: Task[] } {
  const waiting = new Map<string, MapMessage>();
  for (const m of data.messages ?? []) if (m.waitingOn && m.waits) waiting.set(m.waits, m);
  if (!waiting.size) return data;
  return { ...data, nodes: data.nodes.map((n) => {
    const message = waiting.get(n.id);
    return message ? { ...n, asking: { message, whom: partyName(message.waitingOn!, data) } } : n;
  }) };
}

export const partyName = (p: MapParty, data: MapData) => p.kind === "lead" ? say("Lead") : p.kind === "user" ? say("You")
  : data.nodes.find((n) => n.id === p.node)?.title ?? p.name ?? p.node ?? say("Agent");
export const forUser = (m: MapMessage) => m.waitingOn?.kind === "user";

/** 단계의 색. 답을 기다리는 작업은 도는 중이 아니라 기다리는 색으로 보인다. */
export const phaseClass = (n: Task) => `p-${n.asking ? "user" : phaseIn(n)}`;

/** 실행의 이름: 사용자가 요청한 일, 없으면 그래프 이름, 그것도 없으면 프로젝트. */
export const runName = (run: { title?: string; graph?: string }, cwd?: string) => run.title || run.graph || (cwd ? base(cwd) : say("mshr map"));

/** 이름이 겹치는 프로젝트에만 구분에 필요한 상위 디렉터리를 붙인다. */
export function projectLabels(projects: string[]) {
  const paths = projects.map((original) => ({ original, path: original.replaceAll("\\", "/").replace(/\/+$/, "") }));
  return paths.map(({ original, path }, index) => {
    const parts = path.split("/").filter(Boolean);
    for (let depth = 1; depth <= parts.length; depth++) {
      const suffix = parts.slice(-depth).join("/");
      if (!paths.some(({ path: other }, i) => i !== index && (other === suffix || other.endsWith("/" + suffix)))) {
        return original.includes("\\") ? suffix.replaceAll("/", "\\") : suffix;
      }
    }
    return original;
  });
}

/** core가 정해 실어 준 단계. 예전 데이터(phase 없음)만 같은 규칙(phaseOf)으로 계산한다. */
export const phaseIn = (n: MapNode): Phase => n.phase ?? phaseOf(n);

/** 한 줄로 보일 글. */
export const oneLine = (text: string) => plainText(text).replace(/\s+/g, " ");

/** 미리보기에 쓸 요약. 명령의 출력은 서식이 아니므로 그대로 둔다. */
export const summaryLine = (n: MapNode) => n.summary && n.kind !== "run" ? oneLine(n.summary) : n.summary;

/** 결과에서 한 줄. 명령은 종료 코드 말고 마지막에 찍은 말이다. */
export const resultOf = (n: MapNode) => oneLine(headlineOf(n.kind, n.summary) ?? "") || undefined;

export const kindLabel = (n: MapNode) => n.kind === "agent" ? say("Agent") : n.kind === "approval" ? say("Approval") : say("Task");

/** 지금 상태를 만든 작업 구간. 종료 상태와 일치하는(멈췄으면 멈춘) 마지막 구간만 현재 수행자의 근거로 쓴다. */
function workOf(n: MapNode) {
  if (n.kind !== "agent") return undefined;
  const last = n.segments.at(-1);
  const status = n.status === "claimed" ? "running" : n.stopped ? "stopped" : n.status;
  return last?.kind === "work" && last.status === status ? last : undefined;
}

export const executor = (n: MapNode) => n.status === "claimed" ? n.claimedBy : workOf(n)?.by;

/** 에이전트를 실행하는 클라이언트나 러너의 이름 (아이콘을 고르는 값). 아직 정해지지 않았으면 없다. */
export function agentOf(n: MapNode): string | undefined {
  const work = workOf(n);
  if (work) return work.client;
  return n.kind === "agent" && n.route?.kind === "headless" ? n.route.runner : undefined;
}

/** 아이콘 옆에 적을 담당자. 아이콘이 이미 말해 주는 이름은 적지 않는다. */
export function agentName(n: MapNode): string | undefined {
  const name = handling(n)?.name?.replace(/ subagent$/, "");
  const shown = providerOf(agentOf(n));
  // 클라이언트 이름(claude-code)과 기록된 이름(claude)이 달라도 같은 로고면 같은 쪽이다.
  return shown && providerOf(name)?.logo === shown.logo ? undefined : name && workerName(name);
}

/** 맡은 쪽의 이름. 아직 아무도 맡지 않아 정해 둔 길만 알면 그 종류(as)도 있다. */
type Handling = { as?: "runner" | "route"; name?: string };
/** core가 리드를 부르는 이름. 관사가 붙거나 말꼴이 바뀌는 언어가 있어, 문장에는 이름을 끼우지 않고 문장째 옮긴다. */
export const LEAD = "lead agent";
/** core가 영어로 적은 이름("claude-code subagent", "lead agent", runners.ts의 ownerLabel)을 화면의 언어로 적는다. */
export const workerName = (name: string) => name === LEAD ? say("lead agent")
  : name.endsWith(" subagent") ? say("{name} subagent", { name: name.slice(0, -" subagent".length) }) : name;
const spelled = (by: Handling | undefined) => {
  const name = by?.name && workerName(by.name);
  return name === undefined ? undefined : by!.as === "runner" ? say("Runner · {name}", { name }) : by!.as === "route" ? say("Route · {name}", { name }) : name;
};
const routed = (n: MapNode): Handling | undefined => (n.route?.kind === "team" || n.route?.kind === "role") && n.owner ? { as: "route", name: n.owner } : undefined;

export const memberRoute = (n: MapNode) => spelled(routed(n));
export const handler = (n: MapNode) => spelled(handling(n));

function handling(n: MapNode): Handling | undefined {
  if (n.kind !== "agent") return undefined;
  const runner: Handling | undefined = n.route?.kind === "headless" ? { as: "runner", name: n.route.runner } : undefined;
  switch (n.status) {
    case "pending":
    case "blocked":
      return runner ?? routed(n);
    case "ready":
    case "running":
      return runner ?? (n.owner ? { as: "route", name: n.owner } : undefined);
    case "succeeded":
    case "failed": {
      const last = n.segments.at(-1);
      if (last?.kind === "run" && last.status === n.status) return runner;
    }
  }
  return { name: executor(n) };
}

export const shortStatus = (n: Task) => {
  if (n.asking) return forUser(n.asking.message) ? say("waiting for your answer") : say("waiting for {name}", { name: n.asking.whom });
  const phase = phaseIn(n);
  return phase === "done" && n.status !== "succeeded" ? say(n.status) : say(PHASE_SHORT[phase]);
};

export const triesOf = (n: MapNode) => n.segments.filter((s) => s.kind === "run" || s.kind === "work").length;

/** 카드와 표의 칸에 적는 한마디. 아이콘이 완료와 실행을 말해 주므로 글자로는 걸린 시간을 적는다. */
export function noteOf(n: Task, now: number): string {
  const tries = triesOf(n);
  // 카드의 폭은 정해져 있다. 시도 횟수까지 적을 때는 시간에서 초를 뺀다.
  const time = phaseIn(n) === "working" || n.status === "succeeded" ? took(n, now, tries > 1 ? minutes : secs) : undefined;
  const note = n.asking ? say("needs answer") : time ?? shortStatus(n);
  return tries > 1 ? `${note} · ${say("{n} tries", { n: tries })}` : note;
}

export const statusLabel = (n: Task) => {
  const p = phaseIn(n);
  const by = executor(n);
  if (n.asking) return [shortStatus(n), by && workerName(by)].filter(Boolean).join(" · ");
  if (p === "user") return say("waiting for your approval");
  if (p === "lead" || p === "member") return n.owner === LEAD ? say("waiting for lead agent") : n.owner ? say("waiting for {name}", { name: workerName(n.owner) }) : say("waiting for agent");
  return [shortStatus(n), by && workerName(by)].filter(Boolean).join(" · ");
};
export type Paths = Map<string, Set<string>>;

export function description(n: MapNode, paths: Paths) {
  const roots = paths.get(n.id);
  if (roots?.size) return say("Blocked by {names}", { names: [...roots].join(", ") });
  if (phaseIn(n) === "failed") return [n.optional && say("Optional"), summaryLine(n) || say("Failed")].filter(Boolean).join(" · ");
  const p = phaseIn(n);
  return p === "user" || p === "lead" || p === "member" ? statusLabel(n) : [shortStatus(n), agentName(n)].filter(Boolean).join(" · ");
}

export const runnerLabel = (n: MapNode) => {
  if (n.kind !== "agent") return undefined;
  const settings = Object.entries(n.modelEnv ?? {})
    .filter(([name, value]) => value && name !== "MSHR_MODEL_TIER")
    .map(([name, value]) => `${name}=${value}`);
  const runner = n.runner ?? (n.route?.kind === "headless" ? n.route.runner : undefined);
  return [runner && say("Runner · {name}", { name: runner }), n.model, ...settings].filter(Boolean).join(" · ");
};

export const skillsLabel = (n: MapNode) => n.skills?.length ? say("Skills · {names}", { names: n.skills.join(", ") }) : undefined;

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

/** 진행 요약이나 그래프 수정에서 고른 작업만 도드라지게 한다. 보기를 옮겨도 유지한다. */
export type Spot = { phase: Phase } | { edit: number };
export const spotted = (n: MapNode, spot: Spot) => "phase" in spot ? phaseIn(n) === spot.phase : n.origin === spot.edit || n.removed === spot.edit;

/** 도는 그래프에서 작업을 마지막으로 추가한 수정. 끝난 그래프에서는 새 작업을 따로 알릴 일이 없다. */
export const latestAddition = (data: MapData) =>
  data.pace === "stop" ? 0 : data.patches.reduce((latest, p, i) => p.added.length ? i + 1 : latest, 0);

/** 지금 도는 시도가 걸린 시간, 끝났으면 마지막 시도가 걸린 시간. 기다린 시간은 넣지 않는다. */
export function took(n: MapNode, now: number, spell = secs): string | undefined {
  const last = n.segments.at(-1);
  return last && (last.kind === "run" || last.kind === "work") ? spell((last.end ?? now) - last.start) : undefined;
}

const few = (files: string[]) => files.slice(0, 5).join(", ") + (files.length > 5 ? ` +${files.length - 5}` : "");

/** 승인 물음과 함께 알릴 것. */
export const askNews = (n: MapNode): string[] => [
  ...(n.changed ? [n.during ? say("Changed while {steps} ran: {files}. Finished steps are not repeated.", { steps: few(n.during), files: few(n.changed) }) : say("Changed since you were last asked: {files}", { files: few(n.changed) })] : []),
  ...(n.unchecked ? [say("Not checked as they are now: {files}", { files: few(n.unchecked) })] : []),
];
