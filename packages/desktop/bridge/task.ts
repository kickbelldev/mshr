/**
 * 고른 태스크가 하고 있는 일. 명령이면 찍은 글, 에이전트면 한 일을 차례로 보인다. 태스크의 나머지(시킨 일, 앞뒤 태스크 등)는 scene.ts에 있다.
 * 도는 동안에는 지도보다 자주 바뀌므로 화면(Scene)과 따로 보낸다.
 */
import { statSync } from "node:fs";
import { basename } from "node:path";
import { looksLikeError, readTailForAgent, saysSomething, visibleLine, type MapNode } from "@mshr/core";
import { oneLine, phaseIn } from "../../ui/app/format.js";
import { paths as icons } from "../../ui/app/icons.js";
import type { AgentName } from "./agents.js";
import { blocksOf, type Block } from "./blocks.js";
import type { Did, How, Step } from "./steps.js";
import { say } from "./words.js";

/** 고정폭 글 한 줄. head: 원본 로그에서 한 일의 이름. */
export interface Line { text: string; look?: "error" | "added" | "removed" | "head" }
/** 한 일 한 줄. 자세한 것(lines)이 있으면 누를 때 펼치고 접는다. open: 처음부터 펼쳐 둔다. */
export interface Doing {
  id: string; icon: string; verb: string; what: string; state: Did["state"];
  added: number; removed: number; lines: Line[]; open: boolean;
}
export interface View {
  label: string;
  /** 무엇이 잘못됐는지 한 줄과, 그 아래 덧붙이는 말 */
  title?: string; about?: string;
  /** 보일 것이 없을 때, 또는 일부만 보일 때 그 까닭 */
  note?: string;
  steps?: ({ said: Block[] } | { did: Doing })[];
  /** 로그에서 잘라 온 몇 줄 */
  excerpt?: Line[];
  /** 로그 전체. 칸을 가득 채워 보인다. */
  log?: Line[];
}
export interface TaskNow {
  id: string;
  /** 하는 중이면 새로 생긴 것을 따라 내려간다. */
  live: boolean;
  views: View[];
  /** code: 코드 탭에서 이 파일의 경로. 지금은 바뀐 것이 없으면 없다. */
  files: { path: string; added: number; removed: number; code?: string }[];
}

export interface Source {
  /** 명령이나 헤드리스 에이전트가 찍은 글이 있는 파일 */
  log?: string;
  /** 맡은 에이전트가 한 일 */
  steps?: Step[];
  /** 앱에서 맡긴 일이면 그 리드 */
  lead?: AgentName;
  /** 다음 계획으로 바뀐 지난 실행인가 */
  past?: boolean;
  /** 이 절대 경로가 코드 탭에서는 무엇인가 */
  codeOf?: (at: string) => string | undefined;
}

const LOG_BYTES = 512 * 1024;
const LOG_LINES = 4000;
const LINE = 600;
const EXCERPT = 14;
/** 실패한 줄 위로 보일 줄 수. 테스트 러너는 바로 위에 어느 테스트인지 적는다. */
const ABOVE = 2;
const STEPS = 150;
const DETAIL = 24;

const clip = (text: string) => {
  const line = text.replace(/\t/g, "    ");
  return line.length > LINE ? `${line.slice(0, LINE)}…` : line;
};

/** 실패한 까닭을 적은 줄. 집계(1 failed)나 이름뿐인 줄보다 먼저 고른다. */
const REASON = /(^|[\s:(])([\w.]*(Error|Exception)|error|panic|panicked|fatal)\b[^:]*:\s*\S/i;
const FAILED = /^\s*(FAIL|FAILED|not ok|✗|×|✖|✕)(\s|$)|\bFAILED\b/;
const wrong = (line: string) => REASON.test(line) || FAILED.test(line);

let read = { stamp: "", lines: [] as string[] };
/** 로그의 끝부분. 그대로면 다시 읽지 않는다. */
function linesOf(path: string): { lines: string[]; cut: boolean } {
  const { size, mtimeMs } = statSync(path);
  const stamp = [path, size, mtimeMs].join("\0");
  if (stamp !== read.stamp) {
    const lines = readTailForAgent(path, LOG_BYTES).split("\n").map((line) => clip(visibleLine(line)));
    while (lines.length && !lines.at(-1)) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    read = { stamp, lines: lines.slice(-LOG_LINES) };
  }
  return { lines: read.lines, cut: size > LOG_BYTES || read.lines.length === LOG_LINES };
}

const marked = (lines: string[], failed: boolean): Line[] => lines.map((text) => (failed && wrong(text) ? { text, look: "error" } : { text }));

/** 실패한 곳 둘레의 몇 줄. 어디인지 모르면 마지막 몇 줄. */
function excerptOf(lines: string[], at: number): string[] {
  const from = at < 0 ? Math.max(0, lines.length - EXCERPT) : Math.max(0, at - ABOVE);
  const some = lines.slice(from, from + EXCERPT);
  while (some.length && !some[0]!.trim()) some.shift();
  while (some.length && !some.at(-1)!.trim()) some.pop();
  return some;
}

function printed(node: MapNode, path: string | undefined): View[] {
  const failed = phaseIn(node) === "failed";
  const { lines, cut } = path ? linesOf(path) : { lines: [], cut: false };
  // 결과를 끝에 JSON 한 줄로만 찍는 러너도 있다. 그 안의 말은 요약에 있다.
  if (node.kind === "agent" && lines[0]?.startsWith("{")) return [{ label: say("Output"), note: say("This agent only reports when it finishes.") }];
  if (!lines.length) return [{ label: say("Output"), note: phaseIn(node) === "working" ? say("Nothing printed yet.") : say("It printed nothing.") }];
  const all: View = { label: say("Full log"), log: marked(lines, failed), ...(cut ? { note: say("Only the end of a long log is shown.") } : {}) };
  if (!failed) return [{ label: say("Output"), excerpt: marked(excerptOf(lines, -1), false) }, all];
  const reason = lines.findIndex((line) => REASON.test(line));
  const at = reason >= 0 ? reason : lines.findIndex(looksLikeError);
  // 명령은 결과를 끝에 찍는다 (몇 개가 실패했는지 등).
  const last = lines.findLast(saysSomething)?.trim();
  const title = (at < 0 ? last ?? lines.at(-1)! : lines[at]!).trim();
  const code = /^exit \d+/.exec(node.summary ?? "")?.[0];
  return [{ label: say("Error"), title, about: [code, last !== title && last].filter(Boolean).join(" · ") || undefined, excerpt: marked(excerptOf(lines, at), true) }, all];
}

/** open: 하는 중, done: 한 뒤, failed: 못 했을 때의 말. 쓰는 자리에서 say로 옮긴다. */
export const LOOK: Record<How, { icon: string; open: string; done: string; failed: string; many?: (n: number) => string }> = {
  read: { icon: "M5 3.5h9l5 5v12H5zM14 3.5v5h5", open: "Reading", done: "Read", failed: "Could not read", many: (n) => say("{n} files", { n }) },
  search: { icon: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16.2 16.2 21 21", open: "Searching", done: "Searched", failed: "Could not search", many: (n) => say("{n} times", { n }) },
  write: { icon: "M12 5v14M5 12h14", open: "Writing", done: "Wrote", failed: "Could not write" },
  edit: { icon: "m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5", open: "Editing", done: "Edited", failed: "Could not edit" },
  run: { icon: icons.run, open: "Running", done: "Ran", failed: "Could not run" },
  other: { icon: icons.pending, open: "Using", done: "Used", failed: "Could not use" },
};

/** 한 일을 부르는 말. 명령은 실패했어도 돌기는 했다. */
const verbOf = ({ how, refused }: Did, state: Did["state"]) => LOOK[how][state === "failed" && how === "run" && !refused ? "done" : state];

/** 바뀐 줄만. 앞뒤로 같은 줄을 빼고, 짧으면 가운데의 같은 줄도 뺀다. */
export function changedLines(before: string, after: string): Line[] {
  let [old, now] = [before, after].map((text) => (text ? text.replace(/\n$/, "").split("\n") : [])) as [string[], string[]];
  while (old.length && now.length && old[0] === now[0]) [old, now] = [old.slice(1), now.slice(1)];
  while (old.length && now.length && old.at(-1) === now.at(-1)) [old, now] = [old.slice(0, -1), now.slice(0, -1)];
  const removed = (text: string): Line => ({ text: clip(text), look: "removed" });
  const added = (text: string): Line => ({ text: clip(text), look: "added" });
  if (old.length * now.length > 250_000) return [...old.map(removed), ...now.map(added)];
  // common[i][j]: old의 i번째부터와 now의 j번째부터에서 함께 남는 가장 긴 줄 수
  const common = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let j = now.length - 1; j >= 0; j--) {
    common[i]![j] = old[i] === now[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  }
  const out: Line[] = [];
  for (let i = 0, j = 0; i < old.length || j < now.length;) {
    if (i < old.length && j < now.length && old[i] === now[j]) [i, j] = [i + 1, j + 1];
    else if (i < old.length && (j === now.length || common[i + 1]![j]! >= common[i]![j + 1]!)) out.push(removed(old[i++]!));
    else out.push(added(now[j++]!));
  }
  return out;
}

const changesIn = new WeakMap<Did, Line[]>();
function changeOf(did: Did): Line[] {
  let lines = changesIn.get(did);
  if (!lines) changesIn.set(did, (lines = (did.change ?? []).flatMap(([old, now]) => changedLines(old, now))));
  return lines;
}
const count = (lines: Line[], look: Line["look"]) => lines.filter((line) => line.look === look).length;
const outputOf = (did: Did) => (did.output ? did.output.split("\n").map((line) => clip(visibleLine(line))) : []);

/** 결과를 mshr에 적는 명령. 무엇을 적었는지는 결과에 있다. */
const reporting = (step: Step) => step.kind === "did" && step.how === "run" && /^\s*(\S*\/)?msh(\.mjs)?\s/.test(step.what);

/** 하려는 일이 아닌 줄: 어디서 돌리는지, 셸 설정, 주석 */
const SETUP = /^\s*(#.*|(cd|set)\s[^&;|]*(&&|;)?\s*)?$/;
/** 한 일을 부르는 한 줄. 여러 줄 명령은 하려는 일이 나오는 첫 줄로 부른다. */
function nameOf({ how, what }: Did): string {
  const lines = what.split("\n");
  const at = how === "run" ? Math.max(0, lines.findIndex((line) => !SETUP.test(line))) : 0;
  return lines[at]!.trim() + (lines.slice(at + 1).some((line) => line.trim()) ? " …" : "");
}

function doingOf(group: Did[], busy: boolean): Doing {
  const did = group.at(-1)!;
  const look = LOOK[did.how];
  // 태스크가 끝났으면 결과를 못 받은 호출도 끝난 것이다.
  const state = group.some((one) => one.state === "open") ? (busy ? "open" : "done") : group.length === 1 ? did.state : "done";
  const base = { id: group[0]!.call, icon: look.icon, verb: say(verbOf(did, state)), state, added: 0, removed: 0, lines: [], open: false };
  if (group.length > 1) return { ...base, what: look.many!(group.length), lines: group.slice(0, DETAIL).map((one) => ({ text: one.what })) };
  const what = nameOf(did);
  if (state === "failed") {
    const lines = outputOf(did).filter((line) => line.trim());
    const at = lines.findIndex((line) => REASON.test(line));
    const some = excerptOf(lines, at >= 0 ? at : lines.findIndex(looksLikeError));
    return { ...base, what, lines: marked(some, true).slice(0, 8), open: true };
  }
  if (did.change) {
    const lines = changeOf(did);
    return { ...base, what, added: count(lines, "added"), removed: count(lines, "removed"), lines: lines.slice(0, DETAIL) };
  }
  return { ...base, what, lines: did.how === "run" ? outputOf(did).slice(-DETAIL).map((text) => ({ text })) : [] };
}

/** 화면의 한 줄이 될 것. 잇따라 읽고 찾은 것은 한 줄로 묶는다. */
function rowsOf(steps: Step[]): (string | Did[])[] {
  const rows: (string | Did[])[] = [];
  for (const step of steps) {
    if (reporting(step)) continue;
    const group = rows.at(-1);
    if (step.kind === "said") rows.push(step.text);
    else if (Array.isArray(group) && step.how === group[0]!.how && LOOK[step.how].many) group.push(step);
    else rows.push([step]);
  }
  return rows;
}

function did(steps: Step[], busy: boolean): View[] {
  const shown: NonNullable<View["steps"]> = rowsOf(steps).map((row) => (typeof row === "string" ? { said: blocksOf(row) } : { did: doingOf(row, busy) }));
  const last = shown.at(-1);
  // 지금 고치고 있는 곳은 펼쳐 둔다.
  if (busy && last && "did" in last && (last.did.added || last.did.removed)) last.did.open = true;
  const hidden = shown.length - STEPS;
  return [
    { label: say("Activity"), steps: shown.slice(-STEPS), note: hidden > 0 ? say("{n} earlier steps are in the full log.", { n: hidden }) : shown.length ? undefined : busy ? say("Just started.") : say("It finished without using any tools.") },
    { label: say("Full log"), log: transcript(steps) },
  ];
}

function transcript(steps: Step[]): Line[] {
  return steps.flatMap((step): Line[] => {
    if (step.kind === "said") return [...step.text.split("\n").map((text) => ({ text: clip(text) })), { text: "" }];
    const [first, ...rest] = step.what.split("\n");
    const head: Line[] = [{ text: clip(`› ${say(verbOf(step, step.state === "open" ? "done" : step.state))} ${first}`), look: "head" }, ...rest.map((text): Line => ({ text: clip(`  ${text}`), look: "head" }))];
    return [...head, ...changeOf(step), ...(step.change && step.state !== "failed" ? [] : marked(outputOf(step), step.state === "failed")), { text: "" }];
  }).slice(-LOG_LINES);
}

function filesOf(steps: Step[], codeOf: Source["codeOf"]): TaskNow["files"] {
  const files = new Map<string, TaskNow["files"][number]>();
  for (const step of steps) {
    if (step.kind !== "did") continue;
    // 명령은 쓰겠다고 적은 파일 가운데 정말 바뀐 것만. 몇 줄을 바꿨는지는 모른다.
    for (const { at, name } of step.refused ? [] : step.writes ?? []) {
      const code = codeOf?.(at);
      if (code && !files.has(name)) files.set(name, { path: name, added: 0, removed: 0, code });
    }
    if (!step.change || step.state !== "done") continue;
    const code = step.at && codeOf?.(step.at);
    const file = files.get(step.what) ?? { path: step.what, added: 0, removed: 0, ...(code ? { code } : {}) };
    const lines = changeOf(step);
    files.set(step.what, { ...file, added: file.added + count(lines, "added"), removed: file.removed + count(lines, "removed") });
  }
  return [...files.values()];
}

/** 서브에이전트가 한 일을 볼 수 없는 까닭. */
const unseen = ({ lead, past }: Source) => past ? say("What the agent did in an earlier run is not kept.")
  : lead === "codex" ? say("Codex has no record that says which subagent took this task. The lead agent may have done it itself.")
  : lead ? say("There is no record of a subagent for this task. The lead agent may have done it itself.")
  : say("What the agent does shows up only for work you start in this app.");

/** 카드 한 줄에 보려고 거슬러 읽는 만큼 */
const RECENT = 60;
const LAST_BYTES = 8 * 1024;

/** 도는 카드에 적을 지금 하는 일 한 줄. 아직 모르면 undefined. */
export function doingNow(node: MapNode, { steps, log }: Source): string | undefined {
  if (phaseIn(node) !== "working") return undefined;
  const row = steps && rowsOf(steps.slice(-RECENT)).at(-1);
  if (typeof row === "string") return oneLine(row);
  if (row) {
    const { verb, what } = doingOf(row, true);
    // 카드는 좁다: 파일은 이름만, 명령은 어디서 돌리는지를 뺀다.
    const brief = row.length > 1 ? what : row[0]!.change || row[0]!.how === "read" ? basename(what) : what.replace(/^cd [^&;]+(&&|;)\s*/, "");
    return say("{verb} {what}", { verb, what: brief });
  }
  if (steps || !log) return undefined;
  const last = readTailForAgent(log, LAST_BYTES).split("\n").map(visibleLine).findLast(saysSomething);
  // 끝의 결과(JSON)만 찍는 러너가 막 끝났다.
  return last && !(node.kind === "agent" && last.startsWith("{")) ? clip(last.trim()) : undefined;
}

export function taskOf(node: MapNode, source: Source): TaskNow {
  const live = phaseIn(node) === "working";
  const now = { id: node.id, live, files: [] };
  const last = node.segments.findLast((segment) => segment.kind !== "wait")?.kind;
  if (!last || last === "skip" || (!live && !["done", "failed"].includes(phaseIn(node)))) return { ...now, views: [] };
  if (node.kind === "run" || (last === "run" && !source.steps?.length)) return { ...now, views: source.past ? [{ label: say("Output"), note: say("The log of an earlier run is not kept.") }] : printed(node, source.log) };
  if (node.kind === "approval") return { ...now, views: [] };
  if (!source.steps) return { ...now, views: [{ label: say("Activity"), note: unseen(source) }] };
  return { ...now, views: did(source.steps, live), files: filesOf(source.steps, source.codeOf) };
}
