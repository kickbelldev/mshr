/**
 * 데스크톱 앱이 함께 띄우는 프로그램. msh mcp에서 지도를 읽어 화면 한 장(scene.ts)으로 바꿔 앱에 넘기고, 앱의 조작을 받는다.
 * msh와의 약속(도구 이름, 결과 모양)과 다시 읽는 규칙은 Claude·ChatGPT 화면과 같은 코드(packages/ui/app/bridge.ts의 follow)다.
 *
 *   node bridge.mjs <msh.mjs> [프로젝트 폴더]
 *   표준 입력: Command 한 줄에 하나. 표준 출력: Output 한 줄에 하나.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";

import { follow, MapState } from "../../ui/app/bridge.js";
import { type Controls, selectionIn, targetOf } from "../../ui/app/format.js";
import { MAP_RUNS_TOOL, type MapReply, type MapResult, type RunItem } from "../../ui/src/contract.js";
import { projectRoot, type MapData } from "@mshr/core";
import { providerOf } from "../../ui/app/providers.js";
import type { AgentName } from "./agents.js";
import { changesOf, saidOf, sheetOf, treeOf, type Changes, type Remark, type Sheet } from "./changes.js";
import { loginEnv, Requests, type Lead } from "./requests.js";
import { sceneOf, type Look, type Scene } from "./scene.js";
import { haltOf, keyOf, leadOf, placeOf, runOf, worksOf, type Place } from "./works.js";

type Command =
  | { do: "width"; width: number }
  | { do: "select"; id: string | null }
  | { do: "fold"; id: string }
  /** 물음을 펼친 카드를 그려 보니 높이가 이만큼이다. */
  | { do: "height"; key: string; height: number }
  | { do: "open"; key: string }
  | { do: "start"; cwd: string; agent: AgentName; text: string; review: boolean }
  | { do: "begin" }
  | { do: "say"; text: string; notes: Remark[] }
  | { do: "resume" }
  | { do: "stop" }
  /** 바뀐 파일 하나를 골라 본다. */
  | { do: "read"; path: string }
  | { do: "refresh" }
  | { do: "reply"; key: string; kind: "answer" | "approve" | "reject"; text: string };
/** 왼쪽 목록과, 새 요청 화면에서 고를 것. */
interface Desk { groups: ReturnType<typeof worksOf>; at: string; folders: { path: string; label: string }[]; agents: { name: AgentName; label: string; logo: string; ready: boolean }[] }
type Output =
  | { scene: Scene }
  | { desk: Desk }
  /** 보고 있는 일이 바꾼 코드. 바뀐 것이 없거나 알 수 없으면 null. */
  | { changes: Changes | null }
  | { sheet: Sheet }
  | { replied: { key: string; ok: boolean; closed: boolean; note: string } }
  | { started: { ok: boolean; note: string } };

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
let at: Place = { cwd: "", graph: "" };

let map: MapData | null = null;
let controls: Controls = {};
let target = "";
let look: Look = { width: 0, picked: null, unfolded: {}, heights: {} };

const leadHere = () => leadOf(leads, at);
const runHere = () => runOf(runs, at);
/** 리드도 작업도 멈춰 폴더를 더 고치지 않는다. 사용자가 답하면 이어서 도는 일은 아직 끝나지 않았다. */
const over = (lead: Lead) => lead.state !== "working" && !["working", "user"].includes(runOf(runs, { cwd: lead.cwd, graph: lead.name })?.state ?? "");

function paint() {
  const lead = leadHere();
  const scene = sceneOf(map, controls, look, lead && { ...lead, halt: haltOf(lead, runHere()), run: runHere()?.state });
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
  tellLead: (text) => requests.wake(at.graph, text),
});

let changes: Changes | null = null;
let compared = "";
let comparing = 0;
/** 앱이 갖고 있는 파일의 내용(key)과, 사용자가 펼친 큰 파일. */
const sheets = new Map<string, string>();
const opened = new Set<string>();
/** 한 번에 읽는 파일 수 */
const ABREAST = 8;
/** 바뀐 코드를 다시 견준다. 그 사이 다른 일을 골랐으면 나중 것만 보낸다. */
async function compare() {
  const turn = ++comparing;
  const lead = leadHere();
  const now = lead?.base && ((over(lead) && lead.end) || await treeOf(lead.cwd, await env));
  const key = now ? [lead!.base, now].join() : "";
  if (turn !== comparing) return;
  if (key !== compared) {
    const found = now ? await changesOf(lead!.cwd, lead!.base!, now, await env) : null;
    if (turn !== comparing) return;
    [changes, compared] = [found, key];
    for (const path of sheets.keys()) if (!changes?.files.some((file) => file.path === path)) sheets.delete(path);
    send({ changes });
  }
  if (!now || !changes) return;
  const { root, files } = changes;
  const rest = files.filter((file) => sheets.get(file.path) !== file.key && (!file.large || opened.has(file.path)));
  for (let i = 0; i < rest.length; i += ABREAST) {
    const read = await Promise.all(rest.slice(i, i + ABREAST).map(async (file) => sheetOf(root, lead!.base!, now, file, await env)));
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
    [changes, compared] = [null, ""];
    sheets.clear();
    opened.clear();
    send({ changes });
  }
  at = place;
  state.target(place);
  draw();
  refresh();
}

let listed = "";
/** 목록을 다시 읽는다. 보던 일이 바뀌었으면 지도도 바로 읽어 목록과 지도가 다른 말을 하지 않게 한다. */
async function list() {
  const had = runHere()?.updatedAt;
  const before = JSON.stringify(leadHere());
  await requests.deliver().catch(() => {});
  const read = ((await call(MAP_RUNS_TOOL, {})) as MapResult).structuredContent?.runs;
  // 읽지 못했으면 지난 목록을 그대로 둔다.
  [runs, leads] = [read ?? runs, requests.list()];
  for (const lead of leads) if (over(lead)) await requests.settle(lead.name);
  if (!at.cwd) {
    const root = project && projectRoot(project);
    const first = runs.find((run) => !run.past && (!root || run.cwd === root));
    if (first) open({ cwd: first.cwd, graph: first.graph });
  } else {
    if (runHere()?.updatedAt !== had) refresh();
    if (JSON.stringify(leadHere()) !== before) paint();
  }
  const folders = [...new Set([...(project ? [resolve(project)] : []), ...runs.map((run) => run.cwd), ...leads.map((lead) => lead.cwd)])];
  const desk: Desk = {
    groups: worksOf(runs, leads, Date.now()), at: keyOf(at),
    folders: folders.map((path) => ({ path, label: basename(path) })),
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
  start: ({ cwd, agent, text, review }) => {
    requests.start({ cwd, agent, text, review }).then(
      (place) => { open(place); send({ started: { ok: true, note: "" } }); return list(); },
      (e: Error) => send({ started: { ok: false, note: e.message } }),
    );
  },
  say: ({ text, notes }) => void requests.say(at.graph, saidOf(text, notes)).catch(() => {}).then(list),
  begin: () => void requests.begin(at.graph).catch(() => {}).then(list),
  resume: () => void requests.wake(at.graph, "Continue this work from where it stopped. Check msh status first.").catch(() => {}).then(list),
  stop: () => { requests.stop(at.graph); setTimeout(list, 500); },
  read: ({ path }) => { opened.add(path); void compare(); },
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
