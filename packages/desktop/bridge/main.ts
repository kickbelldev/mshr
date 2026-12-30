/**
 * 데스크톱 앱이 함께 띄우는 프로그램. msh mcp에서 지도를 읽어 화면 한 장(scene.ts)으로 바꿔 앱에 넘기고, 앱의 조작을 받는다.
 * msh와의 약속(도구 이름, 결과 모양)과 다시 읽는 규칙은 Claude·ChatGPT 화면과 같은 코드(packages/ui/app/bridge.ts의 follow)다.
 *
 *   MSHR_LANGUAGE=<en|ko|…> node bridge.mjs <msh.mjs> [프로젝트 폴더]
 *   표준 입력: Command 한 줄에 하나. 표준 출력: Output 한 줄에 하나.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";

import { follow, MapState } from "../../ui/app/bridge.js";
import { base, type Controls, oneLine, phaseIn, projectLabels, selectionIn, targetOf } from "../../ui/app/format.js";
import { MAP_RUNS_TOOL, type MapReply, type MapResult, type RunItem } from "../../ui/src/contract.js";
import { physical, projectRoot, Store, type MapData } from "@mshr/core";
import { amendWork, canPart, isInside, listProjects, listWorks, newWorkId, openContext, placeIn, placesOf, projectsOf, readWork, removeFile, saveProject, saveWork, workDir, workGraph, workIdOf, type Project, type Taken, type Work } from "@mshr/project";
import { providerOf } from "../../ui/app/providers.js";
import type { AgentName, Model } from "./agents.js";
import { handedOf, leftBy, swapFile, type Handed } from "./context.js";
import { applyDone, Clashes } from "./auto-apply.js";
import { byTask, changesOf, saidOf, sheetOf, type Changes, type Compared, type Remark, type Shown, type Sheet } from "./changes.js";
import { treesOf, type Trees } from "./folders.js";
import { kindOf } from "./kinds.js";
import { eventsOf, isLoose, placeOfWork } from "./lead-file.js";
import { Notices, type News } from "./notices.js";
import { openFile, type Opener } from "./openers.js";
import { drop, folderOf, foundIn, jot, noteOf, type Folder as ContextFolder, type Found, type Jot, type Jotted, type Note } from "./project-page.js";
import type { Proposal } from "./pull-requests.js";
import { Records, type Viewed } from "./records.js";
import { loginEnv, Requests, whereIs, WORKS_MAX, type Lead } from "./requests.js";
import { pageOf, sortOut, type Page } from "./results.js";
import { keepResults } from "./save.js";
import { adoptOldSettings, forgetProject, setSetting, settingsDesk, settingsHere, type SettingsDesk } from "./settings.js";
import { Skills, tilde, type Gathering, type Reading, type Shelf } from "./skills.js";
import { sceneOf, type Look, type Scene } from "./scene.js";
import { doingNow, taskOf, type TaskNow } from "./task.js";
import { fromCore, say, speakIn } from "./words.js";
import { groupsOf, haltOf, homeOf, keyOf, leadOf, placeOf, runOf, titleOf, workOf, type Group, type Place } from "./works.js";

type Command =
  | { do: "width"; width: number }
  | { do: "select"; id: string | null }
  | { do: "fold"; id: string }
  /** 물음을 펼친 카드를 그려 보니 높이가 이만큼이다. */
  | { do: "height"; key: string; height: number }
  | { do: "open"; key: string }
  /** apart: 내 폴더를 그대로 두고 worktree에서 고친다. */
  | { do: "start"; project: string | null; folders: string[]; agent: AgentName; model: string | null; text: string; files: string[]; apart: boolean; review: boolean; skills: string[]; web: boolean; makes: "skill" | null }
  /** 프로젝트를 만들거나(id가 null) 고친다. */
  | { do: "project"; id: string | null; name: string; folders: { path: string; setup: string }[] }
  | { do: "remove"; id: string }
  /** 작업을 프로젝트로 옮긴다. */
  | { do: "move"; key: string; project: string }
  /** 작업의 이름을 짓는다. 비우면 원래대로 부른다. */
  | { do: "rename"; key: string; title: string }
  /** 작업을 목록에서 치워 두거나 되돌린다. */
  | { do: "archive"; key: string; on: boolean }
  /** 작업을 기록과 worktree까지 지운다. */
  | { do: "erase"; key: string }
  /** 맞는 일만 보인다. 비우면 모두 보인다. */
  | { do: "find"; text: string }
  /** 목록에서 한 묶음의 끝난 일이나 치워 둔 일을 모두 펼치거나 접는다. */
  | { do: "more"; id: string }
  /** 스킬이나 초안의 글을 읽는다. */
  | { do: "read"; key: string }
  /** 모으면 무엇이 바뀌는지 본다. gather는 마지막으로 본 대로 한다. */
  | { do: "look"; items: Parameters<Skills["look"]>[0] }
  | { do: "gather" }
  | { do: "write"; home: string; name: string; about: string; text: string }
  | { do: "amend"; key: string; about: string; text: string }
  | { do: "scrap"; key: string }
  | { do: "save"; key: string; home: string }
  | { do: "discard"; key: string }
  /** 다른 자리의 스킬을 프로젝트에 넣거나 뺀다. */
  | { do: "pick"; project: string; name: string; on: boolean }
  | { do: "begin" }
  /** 리드에게 하는 말. notes: 코드의 줄에 단 말. id: 이 태스크에 대한 말이다. */
  | { do: "say"; text: string; files: string[]; notes: Remark[]; id: string | null }
  /** 앱 밖에서 하던 일을 이어서 시킨다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  | { do: "join"; agent: AgentName; text: string; files: string[]; taken: boolean }
  /** 실패한 태스크를 리드에게 고치라고 하거나, 그대로 다시 돌리라고 한다. */
  | { do: "mend"; ids: string[]; fix: boolean }
  | { do: "resume" }
  | { do: "stop" }
  /** 따로 고친 것을 내 폴더에 넣거나(apply) 새 브랜치에 넣는다(branch). combine: 나도 고친 곳을 리드가 합치게 한다. extend: 올린 풀 리퀘스트에 더한다. */
  | { do: "take"; how: "apply" | "branch" | "combine" | "extend" }
  /** 풀 리퀘스트로 올릴 내용을 보여 달라고 한다. 올리는 것은 publish다. */
  | { do: "propose" }
  | { do: "publish"; key: string; title: string; body: string; draft: boolean }
  /** 고친 폴더를 이 앱(openers.ts)에서 연다. */
  | { do: "launch"; app: string }
  /** 많이 바뀌어 접어 둔 파일을 펼친다. */
  | { do: "unfold"; path: string }
  /** 결과에서 이 파일을 본다. 고친 내용이 바뀌면 새로 보낸다. null이면 코드를 본다. */
  | { do: "see"; path: string | null }
  /** 폴더 없이 맡긴 일의 결과를 이 폴더에 저장한다. all: 중간 자료까지. */
  | { do: "keep"; to: string; all: boolean }
  /** 결과 파일을 늘 여는 앱에서 연다. */
  | { do: "view"; path: string }
  /** 프로젝트의 컨텍스트 폴더를 보거나(id), 그만 본다(null). path: 처음부터 볼 파일. */
  | { do: "context"; id: string | null; path: string | null }
  /** 그 폴더의 파일 하나를 본다. 바뀌면 새로 보낸다. */
  | { do: "note"; path: string }
  /** 그 폴더에서 찾는다. */
  | { do: "hunt"; text: string }
  /** 노트를 쓰거나 고친다. 이름을 바꾸면 그리로 이어진 링크도 함께 바뀐다. */
  | ({ do: "jot" } & Jot)
  /** 파일이나 폴더를 베껴 넣는다. under: 넣을 폴더. 비었으면 맨 위. */
  | { do: "drop"; files: string[]; under: string }
  | { do: "toss"; path: string }
  /** 그 폴더나 파일을 늘 여는 앱에서 연다. */
  | { do: "outside"; path: string | null }
  /** 보고 있는 일이 컨텍스트에서 바꾼 파일을 되돌리거나, 되돌린 것을 다시 넣는다. */
  | { do: "swap"; path: string }
  /** 보고 있는 일의 결과를 이 프로젝트의 컨텍스트에 넣는다. */
  | { do: "share"; project: string; all: boolean }
  | { do: "refresh" }
  /** 화면의 말. 고른 것을 적는 것은 set이다. */
  | { do: "language"; as: string }
  /** 설정 하나를 고른다. project가 null이면 모든 프로젝트의 기본값이고, value가 null이면 고른 것을 없앤다. */
  | { do: "set"; project: string | null; name: string; value: unknown }
  | { do: "reply"; key: string; kind: "answer" | "approve" | "reject"; text: string };
interface Folder { path: string; label: string }
/** apart: worktree를 만들 수 있다. setup: worktree를 만들면 먼저 돌릴 준비 명령. */
interface Registered extends Folder { apart: boolean; setup: string }
/** 왼쪽 목록과, 새 요청이나 프로젝트 화면에서 고를 것. first: 고르지 않았을 때의 프로젝트. folders: 최근에 쓴 폴더. */
interface Desk { groups: Group[]; at: string; projects: { id: string; name: string; folders: Registered[] }[]; first: string | null; folders: Folder[]; agents: { name: AgentName; label: string; logo: string; ready: boolean; models: Model[] }[]; openers: Opener[]; shelf: Shelf; settings: SettingsDesk }
type Output =
  | { scene: Scene }
  | { desk: Desk }
  /** 사용자를 불러야 할 일이 새로 생겼거나, 더는 부를 일이 아니다. */
  | { news: News }
  /** 보고 있는 일이 바꾼 코드. 바뀐 것이 없거나 알 수 없으면 null. */
  | { changes: Changes | null }
  /** 고른 태스크가 하고 있는 일. 고르지 않았으면 null. */
  | { task: TaskNow | null }
  /** 도는 태스크마다 지금 하는 일 한 줄. 아직 모르는 태스크는 없다. */
  | { doing: Record<string, string> }
  | { sheet: Sheet }
  | { page: Page }
  /** 보고 있는 일이 컨텍스트에서 바꾼 파일. 쉬고 있을 때만 있다. */
  | { handed: Handed[] }
  /** 보고 있는 프로젝트의 컨텍스트 폴더. */
  | { folder: ContextFolder }
  | { note: Note }
  | { found: Found }
  | { jotted: Jotted }
  | { proposal: Proposal & { key: string } }
  /** key가 비었으면 단추로 시킨 일이, proposal이면 풀 리퀘스트를 올리는 일이 끝난 것이다. */
  | { replied: { key: string; ok: boolean; closed: boolean; note: string } }
  | { started: { ok: boolean; note: string } }
  /** 저장한 프로젝트. 그새 지워졌으면 null. */
  | { saved: string | null }
  /** 작업을 옮겼는데, 그 작업이 쓰는 폴더 가운데 옮긴 프로젝트에 없는 것이 있다. */
  | { moved: { project: string; name: string; missing: Folder[] } }
  | { reading: Reading }
  | { gathering: Gathering }
  /** 스킬 폴더를 바꾸는 일이 끝났다. what: 무엇을 하던 것인가. */
  | { shelved: { what: "gather" | "write" | "amend" | "scrap" | "save" | "read" | "discard"; ok: boolean; note: string } };

const [msh, project] = process.argv.slice(2);
if (!msh) throw new Error("usage: bridge.mjs <msh.mjs> [project]");
speakIn(process.env.MSHR_LANGUAGE);
const send = (output: Output) => process.stdout.write(JSON.stringify(output) + "\n");

/** msh mcp와 말하는 길. 서버가 죽으면 기다리던 요청을 실패로 끝내고 다음 요청에서 다시 띄운다. */
function server() {
  const TIMEOUT = 45_000;
  let child: ChildProcess | undefined;
  let seq = 0;
  const pending = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  const start = () => {
    const now = spawn(process.execPath, [msh!, "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
    const gone = (why: string) => {
      if (child !== now) return;
      child = undefined;
      for (const { fail } of pending.values()) fail(new Error(why));
      pending.clear();
    };
    now.on("error", (e) => gone(e.message));
    now.on("exit", (code) => gone(say("msh mcp stopped (exit {code})", { code: String(code) })));
    now.stdin.on("error", () => {});
    createInterface({ input: now.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
      const waiting = pending.get(id);
      pending.delete(id);
      if (error) waiting?.fail(new Error(error.message));
      else waiting?.done(result);
    });
    return now;
  };
  return (name: string, args: object) => new Promise<unknown>((done, fail) => {
    child ??= start();
    const id = ++seq;
    const timer = setTimeout(() => pending.delete(id) && fail(new Error(say("msh did not answer"))), TIMEOUT);
    pending.set(id, { done: (v) => (clearTimeout(timer), done(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
  });
}

const env = loginEnv();
// 저장소가 쓰는 필터(git-lfs 등)를 core가 부르는 Git도 찾게 한다.
void env.then(({ PATH }) => { if (PATH) process.env.PATH = PATH; });
const requests = new Requests(resolve(msh), env);
/** 화면에 보일 이유. msh의 오류는 소문자로 시작한다. */
const failure = (e: unknown) => fromCore((e as Error).message).replace(/^[a-z]/, (first) => first.toUpperCase());

const skills = new Skills();
const call = server();
let runs: RunItem[] = [];
let leads: Lead[] = [];
let works: Work[] = [];
let projects: Project[] = [];
const wide = new Set<string>();
let find = "";
let at: Place = { cwd: "", graph: "" };

let map: MapData | null = null;
let controls: Controls = {};
let target = "";
let look: Look = { width: 0, picked: null, unfolded: {}, heights: {} };

/** 초안에는 그것을 쓴 그래프의 이름만 적혀 있다. */
const isDraftOf = (lead: Lead, draft: Shelf["drafts"][number]) => draft.from === placeOfWork(lead).graph;
/** 이 일이 쓰고 사용자가 아직 읽지 않은 스킬. */
const draftOf = (lead: Lead) => drafts.find((draft) => draft.ready && isDraftOf(lead, draft))?.key;
const leadHere = () => leadOf(leads, at);
const runHere = () => runOf(runs, at);
/** 리드도 작업도 멈춰 폴더를 더 고치지 않는다. 사용자가 답하면 이어서 도는 일은 아직 끝나지 않았다. */
const over = (lead: Lead) => lead.state !== "working" && !["working", "user"].includes(runOf(runs, placeOfWork(lead))?.state ?? "");
/** 지금 보는 일이 속한 곳: 프로젝트, 없으면 폴더 */
function homeHere() {
  if (!at.cwd) return undefined;
  const project = homeOf(at, works, projects);
  if (project) return { id: project.id, name: project.name };
  const work = workOf(works, at);
  return work && isLoose(work) ? undefined : { name: base(at.cwd) };
}

/** 보고 있는 일의 폴더의 지금 내용. 아직 읽지 않았으면 없다. */
let contents: Trees | undefined;
/** 보고 있는 일이 바꾼 코드와, 그것을 마지막으로 보낸 대로. */
let shown: Compared | null = null;
let given: Changes | null = null;
let shared = "null";
/** 사용자가 보고 있는 결과와, 그것을 마지막으로 보낸 대로. */
let seen: string | null = null;
let paged = "";
const clashes = new Clashes();

function paint() {
  const [lead, run] = [leadHere(), runHere()];
  const halt = lead && haltOf(lead, run, draftOf(lead));
  const scene = sceneOf(map, controls, look, lead && {
    ...lead, halt, run: run?.state, draft: draftOf(lead),
    where: whereIs(lead, contents), ready: over(lead) || halt === "stalled", clashes: clashes.of(lead),
  }, homeHere(), at.plan ? undefined : workOf(works, at)?.title);
  if (scene.map && look.width > 0) look.shown = { width: look.width, direction: scene.map.direction };
  send({ scene });
  tell();
  share();
}

let agentEnv = process.env;
void env.then((now) => { agentEnv = now; });
const records = new Records(() => agentEnv);
const told = { task: "null", doing: "{}" };
/** 고른 태스크와 도는 태스크들이 하고 있는 일을 읽어, 바뀌었으면 보낸다. */
function tell() {
  const viewed = map && viewedOf(map);
  const picked = look.picked ? map?.nodes.find((n) => n.id === look.picked!.id) : undefined;
  const task = viewed && picked ? taskOf(picked, { ...records.of(picked, viewed), codeOf }) : null;
  const doing = Object.fromEntries((viewed && !viewed.past ? map!.nodes : []).filter((n) => phaseIn(n) === "working").flatMap((n) => {
    const line = doingNow(n, records.of(n, viewed!));
    return line ? [[n.id, line]] : [];
  }));
  const now = { task: JSON.stringify(task), doing: JSON.stringify(doing) };
  if (now.task !== told.task) send({ task });
  if (now.doing !== told.doing) send({ doing });
  Object.assign(told, now);
}
/** 보고 있는 일이 컨텍스트에서 바꾼 파일을, 마지막으로 보낸 대로. */
let handed = "[]";
/** 쉬고 있는 일만 본다. 도는 동안의 것은 아직 넘겨받은 것이 아니다. */
async function hand() {
  const lead = leadHere();
  const wrote = () => (map ? records.all(map.nodes, viewedOf(map)) : new Set<string>());
  const files = lead?.context && over(lead) ? await handedOf(lead.context, wrote, await env).catch(() => []) : [];
  if (lead?.id !== leadHere()?.id) return;
  const now = JSON.stringify(files);
  if (now !== handed) send({ handed: files });
  handed = now;
}

/** 보고 있는 프로젝트 화면과, 마지막으로 보낸 대로. */
let leafing: { id: string; dir: string; path: string | null; folder: string; note: string } | undefined;
/** 앱 밖에서 고친 것도 보이게, 목록을 읽을 때마다 다시 읽는다. */
async function leaf() {
  const page = leafing;
  if (!page) return;
  const folder = folderOf(page.id, page.dir);
  if (JSON.stringify(folder) !== page.folder) send({ folder });
  page.folder = JSON.stringify(folder);
  if (page.path === null) return;
  const path = page.path;
  const note = await noteOf(page.id, page.dir, path, async () => {
    const given = await env;
    for (const lead of leads.filter(({ context }) => context?.project === page.id && context.end).slice(0, 30)) if (await leftBy(lead.context!, path, given)) return titleOf(lead.title ?? runOf(runs, placeOfWork(lead))?.title ?? lead.text);
    return null;
  });
  if (!note || leafing !== page || page.path !== path || JSON.stringify(note) === page.note) return;
  page.note = JSON.stringify(note);
  send({ note });
}
/** 컨텍스트 폴더를 고치고, 안 되면 까닭을 알린다. */
function onContext(work: (dir: string) => unknown) {
  const page = leafing;
  if (!page) return;
  void (async () => work(page.dir))().catch((e: unknown) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } })).then(leaf);
}

/** 이 절대 경로가 코드 탭에서는 무엇인가 */
const codeOf = (at: string) => shown?.changes.files.find((file) => file.at === at)?.path;
function viewedOf(map: MapData): Viewed {
  const lead = leadHere();
  return {
    store: new Store(at.cwd, map.graph ?? null), plan: map.planId ?? map.startedAt, past: !!map.past,
    folders: lead ? foldersOf(lead) : [{ path: at.cwd, label: "" }], ...(lead ? { lead: { agent: lead.agent, events: eventsOf(lead.id) } } : {}),
  };
}

/** 에이전트가 쓴 파일의 자리를 짧게 부르는 법. 폴더가 여럿이면 이름을 앞에 붙인다. 작업의 기록은 저장소에 둘 때와 같게 부른다. */
const foldersOf = (lead: Lead): Folder[] => [
  ...labeled(lead.folders).map(({ label }, i, { length }) => ({ path: placesOf(lead)[i]!, label: length > 1 ? label : "" })),
  { path: workDir(lead.id), label: ".mshr" },
  ...(lead.context ? [{ path: lead.context.dir, label: say("Context") }] : []),
];

/** 태스크를 가리키는 말. 리드는 id로 찾고 사용자는 제목으로 안다. */
function named(id: string) {
  const title = map?.nodes.find((n) => n.id === id)?.title;
  return title && title !== id ? `"${title}" (${id})` : `"${id}"`;
}
/** 단추로 시킨 말. 쓴 글이 없으므로 언제 전해지는지 알린다. */
function ask(text: string) {
  const lead = leadHere();
  if (!lead) return;
  const note = lead.state === "working" ? say("The lead will get this when its turn ends.") : say("Sent to the lead.");
  const answer = (ok: boolean, said: string) => send({ replied: { key: "", ok, closed: false, note: said } });
  requests.say(lead.id, text).then(() => answer(true, note), (e: Error) => answer(false, say("Could not reach the lead: {why}", { why: e.message }))).then(list);
}

const state = new MapState();
const { draw, refresh, stop } = follow(({ data, controls: given }) => {
  [map, controls] = [data, given];
  // 계획이 바뀌면 고른 것도 처음부터.
  const now = map ? targetOf(map, controls) : "";
  if (now !== target) look = { width: look.width, picked: null, unfolded: {}, heights: {} };
  target = now;
  look.picked = map && selectionIn(map.nodes, look.picked);
  paint();
}, state, {
  rest: 10_000,
  call,
  // 이 앱에서 맡긴 일이면 멈춘 리드를 답과 함께 다시 돌린다.
  tellLead: async (text) => { const lead = leadHere(); return !!lead && requests.wake(lead.id, text); },
});

let compared = "";
let comparing = 0;
/** 앱이 갖고 있는 파일의 내용(key)과, 사용자가 펼친 큰 파일. */
const sheets = new Map<string, string>();
const opened = new Set<string>();
/** 한 번에 읽는 파일 수 */
const ABREAST = 8;
/** worktree의 파일이 사용자의 폴더에서는 어디에 있는가. */
function ownPath({ trees = [] }: Lead, path: string): string {
  const tree = trees.find((tree) => isInside(path, tree.path));
  return tree ? join(tree.repo, relative(tree.path, path)) : path;
}
/** 바뀐 파일과, 그 파일을 고친 태스크를 보낸다. 태스크의 이름은 지도에 있다. */
function share() {
  const lead = leadHere();
  given = lead && shown ? sharedOf(lead, shown) : null;
  const now = JSON.stringify(given);
  if (now !== shared) send({ changes: given });
  shared = now;
}
function sharedOf(lead: Lead, { changes, sources }: Compared): Changes {
  const wrote = map ? records.wrote(map.nodes, viewedOf(map)) : new Map<string, Set<string>>();
  const needs = new Map(map?.nodes.map((n) => [n.id, n.needs]));
  const plain = [...sources.values()].some(({ own }) => own);
  // 이어서 시킨 일의 보고가 앞서 말한 결과를 다시 부르지 않아도 그것은 여전히 결과다.
  const said = lead.talk.filter(({ mine }) => !mine).map(({ text }) => text).join("\n");
  const { files, ...rest } = sortOut(byTask(changes, wrote, (id) => map?.nodes.find((n) => n.id === id)?.title ?? id), { wrote, needs, said, plain });
  const taken = whereIs(lead, contents)?.at === "folder";
  return { ...rest, files: taken ? files.map((file) => ({ ...file, at: ownPath(lead, file.at) })) : files };
}
/** 보고 있는 결과를, 바뀌었으면 보낸다. 글에 넣은 그림만 바뀌어도 다시 그려야 한다. */
async function turnPage() {
  const file = given?.files.find(({ path }) => path === seen);
  if (!file || !shown || !given) return;
  const key = JSON.stringify([file.path, file.key, given.files.filter(({ kind }) => kind === "image").map(({ path, key, step }) => [path, key, step])]);
  if (key === paged) return;
  paged = key;
  const page = await pageOf(file.path, { changes: given, sources: shown.sources });
  if (page && paged === key) send({ page });
}
/** 전과 후로 볼 것이 있는 파일. 새로 만든 글은 내용이 곧 바뀐 것이다. */
const compares = ({ kind, how }: Shown) => kind === "code" || (how !== "added" && (kind === "doc" || kind === "table"));
/** 바뀐 코드를 다시 견준다. 그 사이 다른 일을 골랐으면 나중 것만 보낸다. */
async function compare() {
  const turn = ++comparing;
  const lead = leadHere();
  // 준비 명령이 바꾸고 있는 것은 이 작업이 바꾼 것이 아니다.
  const now = lead?.base && !lead.setup && ((over(lead) && lead.end) || await treesOf(lead.id, placesOf(lead), await env));
  const key = now ? JSON.stringify([lead!.base, now]) : "";
  if (turn !== comparing) return;
  const had = JSON.stringify(lead && whereIs(lead, contents));
  contents = now || undefined;
  if (had !== JSON.stringify(lead && whereIs(lead, contents))) paint();
  if (key !== compared) {
    const found = now ? await changesOf(lead!.id, lead!.base!, now, await env) : null;
    if (turn !== comparing) return;
    [shown, compared] = [found, key];
    for (const path of sheets.keys()) if (!shown?.sources.has(path)) sheets.delete(path);
  }
  share();
  tell();
  await hand();
  if (turn !== comparing || !shown) return;
  void turnPage();
  const { changes, sources } = shown;
  const rest = changes.files.filter((file) => compares(file) && sheets.get(file.path) !== file.key && (!file.large || opened.has(file.path)));
  for (let i = 0; i < rest.length; i += ABREAST) {
    const read = await Promise.all(rest.slice(i, i + ABREAST).map(async (file) => sheetOf(file.path, sources.get(file.path)!)));
    if (turn !== comparing) return;
    for (const sheet of read) {
      sheets.set(sheet.path, sheet.key);
      send({ sheet });
    }
  }
}

function open(place: Place) {
  if (keyOf(place) !== keyOf(at)) {
    // 지난 일의 코드를 새로 연 일의 것으로 보이지 않게 먼저 지운다.
    comparing++;
    [shown, compared, contents] = [null, "", undefined];
    sheets.clear();
    opened.clear();
    send({ changes: null });
    if (handed !== "[]") send({ handed: [] });
    handed = "[]";
    [given, shared, seen, paged] = [null, "null", null, ""];
  }
  at = place;
  state.target(place);
  draw();
  refresh();
}

/** 이 자리의 작업. 앱 밖에서 만든 지도면 저장소에 그대로 두고, 그 자리를 가리키는 작업을 만든다. */
function workAt(place: Place, project?: string): Work {
  const known = workOf(works, place);
  if (known) return (project && amendWork(known.id, { project })) || known;
  const run = runs.find((run) => run.cwd === place.cwd && run.graph === place.graph);
  return saveWork({ id: newWorkId(), ...(project ? { project } : {}), folders: [place.cwd], text: run?.title ?? "", at: run ? Date.parse(run.startedAt) : Date.now(), graph: { root: place.cwd, name: place.graph } });
}

const labeled = (paths: string[]): Folder[] => projectLabels(paths).map((label, i) => ({ path: paths[i]!, label }));

let drafts: Shelf["drafts"] = [];
/** 스킬을 바꾸고, 바뀐 목록을 먼저 보낸 뒤 끝났다고 알린다. */
function shelve(what: Extract<Output, { shelved: unknown }>["shelved"]["what"], work: () => string | void) {
  let done: { ok: boolean; note: string };
  try {
    done = { ok: true, note: work() ?? "" };
  } catch (e) {
    done = { ok: false, note: failure(e) };
  }
  void list().catch(() => {}).then(() => send({ shelved: { what, ...done } }));
}

/** 여러 저장소가 바뀌었으면 화면의 경로는 저장소의 이름으로 시작한다. 리드에게는 리드가 도는 폴더에서 찾을 수 있는 경로로 말한다. */
function fromLead(lead: Lead, note: Remark): Remark {
  const at = shown?.changes.files.find((file) => file.path === note.path)?.at;
  return at ? { ...note, path: relative(placeOfWork(lead).cwd, at) } : note;
}

/** worktree를 만들 수 있는 것으로 확인한 폴더. 아닌 폴더는 사용자가 저장소로 만들 수 있어 다시 본다. */
const parting = new Set<string>();
async function registered({ folders: paths, setup }: Project): Promise<Registered[]> {
  const given = await env;
  await Promise.all(paths.map(async (path) => { if (!parting.has(path) && await canPart(path, given)) parting.add(path); }));
  return labeled(paths).map((folder) => ({ ...folder, apart: parting.has(folder.path), setup: setup[folder.path] ?? "" }));
}

const files = (n: number) => n === 1 ? say("{n} file", { n }) : say("{n} files", { n });
const titleHere = (lead: Lead) => lead.title ?? map?.title ?? titleOf(lead.text);
/** 고친 것이 지금 있는 폴더들. */
function foldersHere(): string[] {
  const lead = leadHere();
  if (!lead) return at.cwd ? [at.cwd] : [];
  return whereIs(lead, contents)?.at === "folder" || lead.trees?.some(({ gone }) => gone) ? lead.folders : placesOf(lead);
}
/** 풀 리퀘스트를 올리거나 거기에 더하고, 어떻게 됐는지 알린다. 하다가 실패해도 올린 것까지는 남는다. */
function pulled(key: string, done: Promise<{ pulls: { label: string }[] }>, note: (pulls: string) => string) {
  void done.then(({ pulls }) => send({ replied: { key, ok: true, closed: false, note: note(pulls.map(({ label }) => label).join(", ")) } }), (e: unknown) => send({ replied: { key, ok: false, closed: false, note: failure(e) } }))
    .then(list).then(compare).then(paint);
}
/** 커밋의 제목은 사용자가 마지막으로 시킨 말이다. */
const extend = (lead: Lead) => pulled("", requests.extend(lead.id, titleOf(lead.talk.filter(({ mine }) => mine).at(-1)?.text) || titleHere(lead)), (pulls) => say("Added to pull request {pulls}.", { pulls }));
/** 따로 고친 것을 넣고, 어떻게 됐는지 알린다. */
async function take(lead: Lead, how: "apply" | "branch" | "combine") {
  const told = (note: string, ok = true) => send({ replied: { key: "", ok, closed: false, note } });
  try {
    const taken: (Taken & { branch?: string }) | undefined = await (how === "branch" ? requests.branch(lead.id, titleHere(lead)) : requests[how](lead.id));
    const clashed = clashes.note(lead.id, how === "branch" ? undefined : taken);
    if (!taken) told(say("Sent to the lead. You can apply the result when it is done."));
    else if (how === "branch") {
      if (taken.clashes.length) told(say("{file} builds on changes you have not committed. Commit them first, or apply this to your folder instead.", { file: taken.clashes[0]! }), false);
      else told(taken.files.length ? say("Made the branch {branch} with {files}.", { branch: taken.branch!, files: files(taken.files.length) }) : say("There is nothing new to put on a branch."));
    } else if (clashed) told("");
    else told(taken.files.length ? say("Applied {files} to your folder.", { files: files(taken.files.length) }) : say("Your folder already has all of this."));
  } catch (e) {
    told(failure(e), false);
  }
  await list().then(compare);
  paint();
}

/** 방금 끝난 일을, 설정에 따라 바로 반영한다. 반영하지 못했으면 사용자가 누를 때처럼 남는다. */
async function finished(id: string): Promise<void> {
  const work = readWork(id);
  const [lead] = work ? requests.list([work]) : [];
  if (!lead) return;
  const told = (note: string, ok = true) => { if (leadHere()?.id === id) send({ replied: { key: "", ok, closed: false, note } }); };
  try {
    const { confirm } = settingsHere(homeOf(placeOfWork(lead), works, projects));
    const taken = await applyDone(requests, lead, runOf(runs, placeOfWork(lead)), { confirm, draft: draftOf(lead) });
    if (taken && !clashes.note(id, taken) && taken.files.length) told(say("Applied {files} to your folder.", { files: files(taken.files.length) }));
  } catch (e) {
    told(failure(e), false);
  }
}

let listed = "";
let desk: Desk | undefined;
const board = () => ({ runs, leads, works, projects, wide, at: keyOf(at), now: Date.now(), draftOf, clashed: (lead: Lead) => !!clashes.of(lead) });
/** 목록이 바뀌었으면 보낸다. */
function post() {
  if (!desk) return;
  desk = { ...desk, groups: groupsOf({ ...board(), find }), at: keyOf(at) };
  const now = JSON.stringify(desk);
  if (now !== listed) send({ desk });
  listed = now;
}
const notices = new Notices();
/** 목록을 다시 읽는다. 보던 일이 바뀌었으면 지도도 바로 읽어 목록과 지도가 다른 말을 하지 않게 한다. */
async function list() {
  const had = runHere()?.updatedAt;
  const here = () => JSON.stringify([leadHere(), leadHere() && draftOf(leadHere()!), homeHere(), workOf(works, at)?.title]);
  const before = here();
  await requests.deliver().catch(() => {});
  const read = ((await call(MAP_RUNS_TOOL, {})) as MapResult).structuredContent?.runs;
  // 읽지 못했으면 지난 목록을 그대로 둔다.
  runs = read ?? runs;
  [works, projects] = [listWorks(WORKS_MAX), listProjects()];
  leads = requests.list(works);
  let ended = false;
  for (const lead of leads) if (over(lead) && await requests.settle(lead.id)) {
    ended = true;
    await finished(lead.id);
  }
  if (ended) {
    works = listWorks(WORKS_MAX);
    leads = requests.list(works);
  }
  // 치운 worktree를 다시 만들면 일하는 자리가 바뀐다.
  const moved = works.find((work) => !work.graph && workGraph(work.id) === at.graph);
  if (moved && placeOfWork(moved).cwd !== at.cwd) open({ ...at, cwd: placeOfWork(moved).cwd });
  const opened = project && physical(project);
  const folders = [...new Set([...(opened ? [opened] : []), ...runs.filter((run) => !workIdOf(run.graph)).map((run) => run.cwd), ...works.filter((work) => !isLoose(work)).flatMap((work) => work.folders)])];
  const shelf = skills.shelf(folders);
  // 아직 쓰는 중인 초안은 다 쓴 뒤에 보인다.
  drafts = shelf.drafts = shelf.drafts.filter((draft) => !leads.some((lead) => isDraftOf(lead, draft) && lead.state === "working"));
  if (!at.cwd) {
    const root = project && projectRoot(project);
    const first = runs.find((run) => !run.past && !workOf(works, run)?.archived && (!root || run.cwd === root));
    if (first) open({ cwd: first.cwd, graph: first.graph });
  } else {
    if (runHere()?.updatedAt !== had) refresh();
    if (here() !== before) paint();
  }
  const last = works.find((work) => projects.some(({ id }) => id === work.project))?.project;
  desk = {
    groups: [], at: "",
    projects: await Promise.all(projects.map(async (one) => ({ id: one.id, name: one.name, folders: await registered(one) }))),
    first: (opened && projectsOf(opened, projects)[0]?.id) || last || projects.at(-1)?.id || null,
    folders: labeled(folders),
    agents: (await requests.agents()).map(({ name, ready, models }) => ({ name, ready, models, ...providerOf(name)! })),
    openers: await requests.openers(),
    shelf,
    settings: settingsDesk(projects),
  };
  post();
  await leaf();
  // 오래전에 시작한 일은 끝나면서 접힌다. 접힌 일도 알린다.
  const news = notices.read(groupsOf({ ...board(), wide: new Set(["", ...projects.map(({ id }) => id)]) }));
  if (news.show.length || news.gone.length) send({ news });
}

const actions: { [K in Command["do"]]: (c: Extract<Command, { do: K }>) => void } = {
  width: (c) => { if (look.width !== c.width) { look.width = c.width; paint(); } },
  select: ({ id }) => {
    look.picked = map?.nodes.find((n) => n.id === id && n.status !== "removed") ?? null;
    paint();
  },
  fold: ({ id }) => { look.unfolded = { ...look.unfolded, [id]: !look.unfolded[id] }; paint(); },
  height: ({ key, height }) => { look.heights[key] = height; paint(); },
  open: ({ key }) => { open(placeOf(key)); void list().then(compare); },
  start: ({ project, makes, model, ...ask }) => {
    requests.start({ ...ask, project: project ?? undefined, model: model ?? undefined, ...(makes ? { makes } : {}) }).then(
      (lead) => { open(placeOfWork(lead)); send({ started: { ok: true, note: "" } }); return list(); },
      (e: Error) => send({ started: { ok: false, note: failure(e) } }),
    );
  },
  project: ({ id, name, folders }) => {
    const setup = Object.fromEntries(folders.map((folder) => [physical(folder.path), folder.setup]));
    const saved = saveProject({ ...(id ? { id } : {}), name, folders: folders.map(({ path }) => path), setup });
    void list().then(() => send({ saved: saved?.id ?? null }));
  },
  remove: ({ id }) => { forgetProject(projects, id); void list(); },
  move: ({ key, project }) => {
    const to = projects.find(({ id }) => id === project);
    if (!to) return;
    const work = workAt(placeOf(key), to.id);
    const missing = labeled(isLoose(work) ? [] : work.folders).filter(({ path }) => !to.folders.includes(path));
    void list().then(() => missing.length && send({ moved: { project: to.id, name: to.name, missing } }));
  },
  rename: ({ key, title }) => { amendWork(workAt(placeOf(key)).id, { title: oneLine(title) || undefined }); void list(); },
  archive: ({ key, on }) => { amendWork(workAt(placeOf(key)).id, { archived: on || undefined }); void list(); },
  erase: ({ key }) => {
    const work = workOf(works, placeOf(key));
    if (!work || work.graph) return;
    requests.remove(work.id).then(() => {
      // 보던 일이면 남은 일 가운데 하나를 연다.
      if (workOf([work], at)) {
        stop();
        [at, map] = [{ cwd: "", graph: "" }, null];
      }
    }, (e: Error) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } })).then(list).then(paint);
  },
  find: ({ text }) => { find = text; post(); },
  more: ({ id }) => { if (!wide.delete(id)) wide.add(id); post(); },
  say: ({ text, files, notes, id }) => {
    const lead = leadHere();
    if (lead) void requests.say(lead.id, (id ? `${say("About the task {task}:", { task: named(id) })}\n\n` : "") + saidOf(text, notes.map((note) => fromLead(lead, note))), files).catch(() => {}).then(list);
  },
  mend: ({ ids, fix }) => ask(ids.map((id) => (fix ? say("The task {task} failed. Find out why, fix it, then run it again.", { task: named(id) }) : say("Run the task {task} again as it is.", { task: named(id) }))).join("\n")),
  join: ({ agent, text, files, taken }) => {
    if (!at.cwd || at.plan) return;
    const work = workAt(at);
    // 목록에 바로 앱의 일로 보이게, 띄우는 동안 한 번 읽고 띄운 뒤에 다시 읽는다.
    const done = requests.join(work, { agent, text, files, taken }).catch(() => {});
    void list().then(() => done).then(list);
  },
  begin: () => { const lead = leadHere(); if (lead) void requests.begin(lead.id).catch(() => {}).then(list); },
  resume: () => { const lead = leadHere(); if (lead) void requests.wake(lead.id, "Continue this work from where it stopped. If it has an msh graph, check msh status first.").catch(() => {}).then(list); },
  stop: () => { const lead = leadHere(); if (lead) requests.stop(lead.id); setTimeout(list, 500); },
  take: ({ how }) => { const lead = leadHere(); if (lead) void (how === "extend" ? extend(lead) : take(lead, how)); },
  propose: () => {
    const lead = leadHere();
    if (!lead) return;
    requests.propose(lead.id, titleHere(lead), lead.said ?? "")
      .then((proposal) => send({ proposal: { key: lead.id, ...proposal } }), (e: unknown) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } }));
  },
  publish: ({ key, title, body, draft }) => pulled("proposal", requests.publish(key, { title, body, draft }), (pulls) => say("Opened pull request {pulls}.", { pulls })),
  launch: ({ app }) => {
    requests.open(app, foldersHere()).catch((e: unknown) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } }));
  },
  unfold: ({ path }) => { opened.add(path); void compare(); },
  see: ({ path }) => { [seen, paged] = [path, ""]; void turnPage(); },
  keep: ({ to, all }) => {
    const lead = leadHere();
    if (!lead || !given) return;
    const answer = (ok: boolean, note: string) => send({ replied: { key: "", ok, closed: false, note } });
    keepResults(titleHere(lead), given.files, to, all).then((place) => answer(true, say("Saved to {place}.", { place: tilde(place) })), (e: unknown) => answer(false, failure(e)));
  },
  view: ({ path }) => {
    const file = given?.files.find((file) => file.path === path);
    if (file && file.kind !== "code") openFile(file.at, agentEnv).catch((e: unknown) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } }));
  },
  context: ({ id, path }) => {
    const project = projects.find((project) => project.id === id) ?? listProjects().find((project) => project.id === id);
    leafing = project && { id: project.id, dir: openContext(project), path, folder: "", note: "" };
    void leaf();
  },
  note: ({ path }) => { if (leafing) Object.assign(leafing, { path, note: "" }); void leaf(); },
  hunt: ({ text }) => { if (leafing) send({ found: foundIn(leafing.dir, text) }); },
  jot: ({ do: _, ...note }) => onContext((dir) => {
    let jotted: Jotted;
    try {
      jotted = jot(dir, note);
    } catch (e) {
      jotted = { ok: false, note: failure(e) };
    }
    if (jotted.ok && leafing) Object.assign(leafing, { path: jotted.path, note: "" });
    send({ jotted });
  }),
  drop: ({ files, under }) => onContext((dir) => {
    const path = drop(dir, files, under);
    if (path && leafing) Object.assign(leafing, { path, note: "" });
  }),
  toss: ({ path }) => onContext((dir) => {
    removeFile(dir, path);
    if (leafing?.path === path) leafing.path = null;
  }),
  // 스크립트는 여는 것이 곧 실행일 수 있어, 들어 있는 폴더를 연다.
  outside: ({ path }) => onContext(async (dir) => (path === null || kindOf(path, true) === "code" ? requests.open("folder", [path === null ? dir : dirname(placeIn(dir, path))]) : openFile(placeIn(dir, path), agentEnv))),
  swap: ({ path }) => {
    const span = leadHere()?.context;
    if (span) void env.then((given) => swapFile(span, path, given)).catch((e: unknown) => send({ replied: { key: "", ok: false, closed: false, note: failure(e) } })).then(hand).then(leaf);
  },
  share: ({ project: id, all }) => {
    const [lead, to] = [leadHere(), projects.find((project) => project.id === id)];
    if (!lead || !given || !to) return;
    const answer = (ok: boolean, note: string) => send({ replied: { key: "", ok, closed: false, note } });
    keepResults(titleHere(lead), given.files, openContext(to), all).then(() => answer(true, say("Added to {project}.", { project: to.name })), (e: unknown) => answer(false, failure(e))).then(leaf);
  },
  read: ({ key }) => {
    try {
      send({ reading: skills.open(key) });
    } catch (e) {
      send({ shelved: { what: "read", ok: false, note: failure(e) } });
    }
  },
  look: ({ items }) => send({ gathering: skills.look(items) }),
  gather: () => shelve("gather", () => skills.gather()),
  write: ({ home, name, about, text }) => shelve("write", () => skills.write(home, { name, about, text })),
  amend: ({ key, about, text }) => shelve("amend", () => skills.amend(key, { about, text })),
  scrap: ({ key }) => shelve("scrap", () => skills.scrap(key)),
  save: ({ key, home }) => shelve("save", () => skills.save(key, home)),
  discard: ({ key }) => shelve("discard", () => skills.discard(key)),
  pick: ({ project, name, on }) => { skills.pick(project, name, on); void list(); },
  refresh: () => { refresh(); void list().then(compare); },
  // 이미 보낸 것도 새 말로 다시 보낸다.
  language: ({ as }) => {
    speakIn(as);
    [told.task, told.doing, listed, compared, paged, handed] = ["", "", "", "", "", ""];
    if (leafing) Object.assign(leafing, { note: "" });
    sheets.clear();
    paint();
    refresh();
    void list().then(compare);
  },
  set: ({ do: _, ...choice }) => {
    try {
      setSetting(projects, choice);
    } catch (e) {
      process.stderr.write(`mshr: could not save the setting ${choice.name}: ${(e as Error).message}\n`);
    }
    void list();
  },
  reply: ({ key, kind, text }) => {
    const answer = (ok: boolean, closed: boolean, note: string) => send({ replied: { key, ok, closed, note } });
    const node = map?.nodes.find((n) => n.ask === key);
    const reply: MapReply | undefined = kind === "answer" ? { kind, message: key, text } : node && { kind, node: node.id, ask: key, text };
    if (!controls.onReply || !reply) return answer(false, true, say("Nothing was sent: this was already answered."));
    controls.onReply(reply).then((r) => answer(r.ok, !!r.closed, r.note), (e: Error) => answer(false, false, e.message));
  },
};

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    const command = JSON.parse(line) as Command;
    (actions[command.do] as (c: Command) => void)(command);
  })
  // 앱이 닫히면 함께 끝난다. msh mcp도 표준 입력이 닫혀 끝난다.
  .on("close", () => process.exit(0));

async function watch() {
  await list().then(compare).catch((e: Error) => process.stderr.write(`mshr: could not read the work list: ${e.message}\n`));
  setTimeout(watch, 3000);
}
try {
  adoptOldSettings();
} catch (e) {
  process.stderr.write(`mshr: could not carry over the settings: ${(e as Error).message}\n`);
}
void watch();
/** 다 넣고 오래된 worktree를 치운다. 앱을 며칠씩 켜 둘 수 있다. */
const tidy = () => void requests.tidy().catch((e: Error) => process.stderr.write(`mshr: could not clear old copies: ${e.message}\n`));
tidy();
setInterval(tidy, 6 * 3_600_000);
setInterval(tell, 1000);
