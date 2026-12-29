/**
 * 데스크톱 앱이 함께 띄우는 프로그램. msh mcp에서 지도를 읽어 화면 한 장(scene.ts)으로 바꿔 앱에 넘기고, 앱의 조작을 받는다.
 * msh와의 약속(도구 이름, 결과 모양)과 다시 읽는 규칙은 Claude·ChatGPT 화면과 같은 코드(packages/ui/app/bridge.ts의 follow)다.
 *
 *   node bridge.mjs <msh.mjs> [프로젝트 폴더]
 *   표준 입력: Command 한 줄에 하나. 표준 출력: Output 한 줄에 하나.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import { follow, MapState } from "../../ui/app/bridge.js";
import { base, type Controls, projectLabels, selectionIn, targetOf } from "../../ui/app/format.js";
import { MAP_RUNS_TOOL, type MapReply, type MapResult, type RunItem } from "../../ui/src/contract.js";
import { listProjects, listWorks, moveWork, newWorkId, physical, projectRoot, projectsOf, removeProject, saveProject, saveWork, type MapData, type Project, type Work } from "@mshr/core";
import { providerOf } from "../../ui/app/providers.js";
import type { AgentName } from "./agents.js";
import { changesOf, treesOf, type Changes } from "./changes.js";
import { loginEnv, placeOfWork, Requests, WORKS_MAX, type Lead } from "./requests.js";
import { sceneOf, type Look, type Scene } from "./scene.js";
import { groupsOf, haltOf, homeOf, keyOf, leadOf, placeOf, runOf, workOf, type Group, type Place } from "./works.js";

type Command =
  | { do: "width"; width: number }
  | { do: "select"; id: string | null }
  | { do: "fold"; id: string }
  /** 물음을 펼친 카드를 그려 보니 높이가 이만큼이다. */
  | { do: "height"; key: string; height: number }
  | { do: "open"; key: string }
  | { do: "start"; project: string; folders: string[]; agent: AgentName; text: string; review: boolean }
  /** 프로젝트를 만들거나(id가 null) 고친다. */
  | { do: "project"; id: string | null; name: string; folders: string[] }
  | { do: "remove"; id: string }
  /** 작업을 프로젝트로 옮긴다. */
  | { do: "move"; key: string; project: string }
  /** 목록에서 한 묶음의 끝난 일을 모두 펼치거나 접는다. */
  | { do: "more"; id: string }
  | { do: "begin" }
  | { do: "say"; text: string }
  /** 앱 밖에서 하던 일을 이어서 시킨다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  | { do: "join"; agent: AgentName; text: string; taken: boolean }
  | { do: "resume" }
  | { do: "stop" }
  /** 바뀐 파일 하나를 골라 본다. */
  | { do: "read"; path: string }
  | { do: "refresh" }
  | { do: "reply"; key: string; kind: "answer" | "approve" | "reject"; text: string };
interface Folder { path: string; label: string }
/** 왼쪽 목록과, 새 요청이나 프로젝트 화면에서 고를 것. first: 고르지 않았을 때의 프로젝트. folders: 최근에 쓴 폴더. */
interface Desk { groups: Group[]; at: string; projects: { id: string; name: string; folders: Folder[] }[]; first: string | null; folders: Folder[]; agents: { name: AgentName; label: string; logo: string; ready: boolean }[] }
type Output =
  | { scene: Scene }
  | { desk: Desk }
  /** 보고 있는 일이 바꾼 코드. 바뀐 것이 없거나 알 수 없으면 null. */
  | { changes: Changes | null }
  | { replied: { key: string; ok: boolean; closed: boolean; note: string } }
  | { started: { ok: boolean; note: string } }
  /** 저장한 프로젝트. 그새 지워졌으면 null. */
  | { saved: string | null }
  /** 작업을 옮겼는데, 그 작업이 쓰는 폴더 가운데 옮긴 프로젝트에 없는 것이 있다. */
  | { moved: { project: string; name: string; missing: Folder[] } };

const [msh, project] = process.argv.slice(2);
if (!msh) throw new Error("usage: bridge.mjs <msh.mjs> [project]");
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
    now.on("exit", (code) => gone(`msh mcp stopped (exit ${code})`));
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
    const timer = setTimeout(() => pending.delete(id) && fail(new Error("msh did not answer")), TIMEOUT);
    pending.set(id, { done: (v) => (clearTimeout(timer), done(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
  });
}

const env = loginEnv();
const requests = new Requests(resolve(msh), env);
const call = server();
let runs: RunItem[] = [];
let leads: Lead[] = [];
let works: Work[] = [];
let projects: Project[] = [];
const wide = new Set<string>();
let at: Place = { cwd: "", graph: "" };

let map: MapData | null = null;
let controls: Controls = {};
let target = "";
let look: Look = { width: 0, picked: null, unfolded: {}, heights: {} };

const leadHere = () => leadOf(leads, at);
const runHere = () => runOf(runs, at);
/** 리드도 작업도 멈춰 폴더를 더 고치지 않는다. 사용자가 답하면 이어서 도는 일은 아직 끝나지 않았다. */
const over = (lead: Lead) => lead.state !== "working" && !["working", "user"].includes(runOf(runs, placeOfWork(lead))?.state ?? "");
/** 지금 보는 일이 속한 곳: 프로젝트, 없으면 폴더 */
function homeHere() {
  if (!at.cwd) return undefined;
  const project = homeOf(at, works, projects);
  return project ? { id: project.id, name: project.name } : { name: base(at.cwd) };
}

function paint() {
  const lead = leadHere();
  const scene = sceneOf(map, controls, look, lead && { ...lead, halt: haltOf(lead, runHere()), run: runHere()?.state }, homeHere());
  if (scene.map && look.width > 0) look.shown = { width: look.width, direction: scene.map.direction };
  send({ scene });
}

const state = new MapState();
const { draw, refresh } = follow(({ data, controls: given }) => {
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

let reading: string | undefined;
let compared = "";
let comparing = 0;
/** 바뀐 코드를 다시 견준다. 그 사이 다른 일이나 다른 파일을 골랐으면 나중 것만 보낸다. */
async function compare() {
  const turn = ++comparing;
  const lead = leadHere();
  const now = lead?.base && ((over(lead) && lead.end) || await treesOf(lead.folders, await env));
  const key = now ? JSON.stringify([lead!.base, now, reading]) : "";
  if (turn !== comparing || key === compared) return;
  const changes = now ? await changesOf(lead!.base!, now, reading, await env) : null;
  if (turn !== comparing) return;
  compared = key;
  send({ changes });
}

function open(place: Place) {
  if (keyOf(place) !== keyOf(at)) {
    // 지난 일의 코드를 새로 연 일의 것으로 보이지 않게 먼저 지운다.
    comparing++;
    reading = undefined;
    compared = "";
    send({ changes: null });
  }
  at = place;
  state.target(place);
  draw();
  refresh();
}

/** 이 자리의 작업. 앱 밖에서 만든 지도면 저장소에 그대로 두고, 그 자리를 가리키는 작업을 만든다. */
function workAt(place: Place, project?: string): Work {
  const known = workOf(works, place);
  if (known) return (project && moveWork(known.id, project)) || known;
  const run = runs.find((run) => run.cwd === place.cwd && run.graph === place.graph);
  return saveWork({ id: newWorkId(), ...(project ? { project } : {}), folders: [place.cwd], text: run?.title ?? "", at: run ? Date.parse(run.startedAt) : Date.now(), graph: { root: place.cwd, name: place.graph } });
}

const labeled = (paths: string[]): Folder[] => projectLabels(paths).map((label, i) => ({ path: paths[i]!, label }));

let listed = "";
/** 목록을 다시 읽는다. 보던 일이 바뀌었으면 지도도 바로 읽어 목록과 지도가 다른 말을 하지 않게 한다. */
async function list() {
  const had = runHere()?.updatedAt;
  const here = () => JSON.stringify([leadHere(), homeHere()]);
  const before = here();
  await requests.deliver().catch(() => {});
  const read = ((await call(MAP_RUNS_TOOL, {})) as MapResult).structuredContent?.runs;
  // 읽지 못했으면 지난 목록을 그대로 둔다.
  runs = read ?? runs;
  [works, projects] = [listWorks(WORKS_MAX), listProjects()];
  leads = requests.list(works);
  for (const lead of leads) if (over(lead)) await requests.settle(lead.id);
  if (!at.cwd) {
    const root = project && projectRoot(project);
    const first = runs.find((run) => !run.past && (!root || run.cwd === root));
    if (first) open({ cwd: first.cwd, graph: first.graph });
  } else {
    if (runHere()?.updatedAt !== had) refresh();
    if (here() !== before) paint();
  }
  const opened = project && physical(project);
  const folders = [...new Set([...(opened ? [opened] : []), ...runs.map((run) => run.cwd), ...works.flatMap((work) => work.folders)])];
  const last = works.find((work) => projects.some(({ id }) => id === work.project))?.project;
  const desk: Desk = {
    groups: groupsOf({ runs, leads, works, projects, wide, at: keyOf(at), now: Date.now() }), at: keyOf(at),
    projects: projects.map(({ id, name, folders }) => ({ id, name, folders: labeled(folders) })),
    first: (opened && projectsOf(opened, projects)[0]?.id) || last || projects.at(-1)?.id || null,
    folders: labeled(folders),
    agents: (await requests.agents()).map(({ name, ready }) => ({ name, ready, ...providerOf(name)! })),
  };
  const now = JSON.stringify(desk);
  if (now !== listed) send({ desk });
  listed = now;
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
  start: ({ project, folders, agent, text, review }) => {
    requests.start({ project, folders, agent, text, review }).then(
      (lead) => { open(placeOfWork(lead)); send({ started: { ok: true, note: "" } }); return list(); },
      (e: Error) => send({ started: { ok: false, note: e.message } }),
    );
  },
  project: ({ id, name, folders }) => {
    const saved = saveProject({ ...(id ? { id } : {}), name, folders });
    void list().then(() => send({ saved: saved?.id ?? null }));
  },
  remove: ({ id }) => { removeProject(id); void list(); },
  move: ({ key, project }) => {
    const to = projects.find(({ id }) => id === project);
    if (!to) return;
    const work = workAt(placeOf(key), to.id);
    const missing = labeled(work.folders).filter(({ path }) => !to.folders.includes(path));
    void list().then(() => missing.length && send({ moved: { project: to.id, name: to.name, missing } }));
  },
  more: ({ id }) => { if (!wide.delete(id)) wide.add(id); void list(); },
  say: ({ text }) => { const lead = leadHere(); if (lead) void requests.say(lead.id, text).catch(() => {}).then(list); },
  join: ({ agent, text, taken }) => {
    if (!at.cwd || at.plan) return;
    const work = workAt(at);
    // 목록에 바로 앱의 일로 보이게, 띄우는 동안 한 번 읽고 띄운 뒤에 다시 읽는다.
    const done = requests.join(work, { agent, text, taken }).catch(() => {});
    void list().then(() => done).then(list);
  },
  begin: () => { const lead = leadHere(); if (lead) void requests.begin(lead.id).catch(() => {}).then(list); },
  resume: () => { const lead = leadHere(); if (lead) void requests.wake(lead.id, "Continue this work from where it stopped. Check msh status first.").catch(() => {}).then(list); },
  stop: () => { const lead = leadHere(); if (lead) requests.stop(lead.id); setTimeout(list, 500); },
  read: ({ path }) => { reading = path; void compare(); },
  refresh: () => { refresh(); void list().then(compare); },
  reply: ({ key, kind, text }) => {
    const answer = (ok: boolean, closed: boolean, note: string) => send({ replied: { key, ok, closed, note } });
    const node = map?.nodes.find((n) => n.ask === key);
    const reply: MapReply | undefined = kind === "answer" ? { kind, message: key, text } : node && { kind, node: node.id, ask: key, text };
    if (!controls.onReply || !reply) return answer(false, true, "Nothing was sent: this was already answered.");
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
void watch();
