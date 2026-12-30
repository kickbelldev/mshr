/**
 * 앱에서 맡긴 일. 요청 하나가 작업(@mshr/project의 works.ts) 하나이고, 화면 없이 도는 리드 에이전트가 하나 붙는다.
 * 작업의 폴더를 앱이 먼저 만들므로 계획이 생기기 전에도 목록에 보이고, 한 폴더에 여러 일을 맡겨도 서로 덮지 않는다.
 *
 * 에이전트는 앱이 닫혀도 계속 돈다. 그래서 상태는 기억해 두지 않고 작업의 폴더에서 다시 읽는다:
 * lead.json은 리드가 누구이고 어느 프로세스인지, lead.jsonl은 에이전트가 찍은 것 그대로다.
 * 무엇을 맡겼고 어느 프로젝트의 일인지는 work.json에 있다. 자주 바뀌는 lead.json과 나눠, 도는 중에 작업을 옮겨도 서로 덮지 않는다.
 *
 * 따로 고치기로 한 일은 저장소마다 worktree를 두고 거기서 한다 (@mshr/project의 work-trees.ts). 원래 폴더에는 사용자가 누를 때 넣는다.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, appendFileSync, chmodSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, parse, sep } from "node:path";
import { physical, processStart, replaceFile } from "@mshr/core";
import { amendWork, applyTrees, branchTrees, briefOf, catchUp, findSkill, freshen, isInside, listWorks, makeTrees, newWorkId, placesOf, readWork, removeWork, saveWork, setupOf, stateHome, workDir, tidyTrees, type Taken, type Work, type WorkTree } from "@mshr/project";
import { AGENTS, type AgentName, type Entry, type Model } from "./agents.js";
import { closeSpan, openSpan, projectOf } from "./context.js";
import { treesOf, type Trees } from "./folders.js";
import { baseAfter, eventsOf, isLoose, keepTrees, placeOfWork, readLead, resultsOf, saveLead, type LeadFile, type Record_ } from "./lead-file.js";
import { Lines } from "./lines.js";
import { openersIn, openIn, type Opener } from "./openers.js";
import { extend, propose, publish, type Proposal } from "./pull-requests.js";
import { failureText, isPending, SETUP, setupLine, type Setup } from "./setup.js";
import { locale, say } from "./words.js";

/** 따로 고친 것이 지금 어디에 있는가. copy: 아직 어디에도 넣지 않은 것이 있다. 따로 고치지 않거나 바뀐 것이 없으면 undefined. */
export type Whereabouts = { at: "copy" | "folder" } | { at: "branch"; name: string };
export function whereIs({ trees = [], end }: Pick<Lead, "trees" | "end">, now: Trees | undefined = end): Whereabouts | undefined {
  const left = trees.some(({ path, synced, branch, gone }) => !gone && Object.entries(now ?? {}).some(([place, tree]) => isInside(place, path) && tree !== synced && tree !== branch?.tree));
  const branch = trees.find((tree) => tree.branch)?.branch;
  return left ? { at: "copy" } : branch ? { at: "branch", name: branch.name } : trees.some((tree) => tree.at) ? { at: "folder" } : undefined;
}

export interface Lead extends Omit<Record_, "process" | "session" | "later"> {
  /** working: 돌고 있다. done, failed: 할 말을 마치고 끝났다. stopped: 중간에 멈췄다. */
  state: "working" | "done" | "failed" | "stopped";
  /** 가장 최근에 한 말. 끝났으면 마지막 보고나 실패 이유. */
  said?: string;
  /** 사용자가 한 말과, 차례마다 리드가 마지막으로 한 말. failed: 준비 명령이 실패했다고 앱이 알리는 말. */
  talk: { mine: boolean; text: string; failed?: true }[];
  /** 리드를 시작하기 전에 돌리고 있는 준비 명령 */
  setup?: string;
  /** 지금 하는 일 */
  doing?: string;
}

/** 앱이 로그에 직접 남기는 줄: 여기서 새 차례가 시작한다. text는 사용자가 한 말. 앱이 대신 전한 것(지도에서 한 답)이면 없다. */
const TURN = "mshr.turn";
/** 목록에 두는 작업 수. 오래된 것부터 뺀다. */
export const WORKS_MAX = 200;

/** 새 스킬을 쓰는 일. 쓴 것은 초안으로 남고, 사용자가 앱에서 읽고 저장해야 스킬이 된다. */
const SKILL_RULES = `- Pick a short name (lower-case letters, digits, hyphens) that \`msh skills\` does not list. Run \`msh skills draft <name>\`: it says where to write it. Run it again when you are done, until it says the draft is ready.
- Read what you need in this folder to learn how the work is really done here, but change nothing outside the draft. No msh graph is needed.
- The description says when an agent should use it. Keep the instructions to what an agent would otherwise get wrong. Write in the language the user wrote in.
- The user reads the draft in the app and decides whether to save it. Do not put it anywhere else.
- If you cannot write it without an answer, end your turn with the question. Otherwise end with one or two sentences, in the user's language, on what the skill does.`;

const teaching = ({ text }: Record_) => `The user asked for a new skill in the mshr desktop app:

<request>
${text.trim()}
</request>

A skill is a folder with a SKILL.md that tells an agent how to do one kind of work. Write one that does what the user asked.
${SKILL_RULES}`;

const APP_ONLY = `- The user sees only the app, not this conversation. Ask through msh (msh ask, approve nodes). If nothing can continue until the user answers, end your turn: the app starts you again with the answer.
`;

/** 앱 밖에서 하던 일을 이어받을 때. 무엇을 할지는 사용자의 말(followUp)이 뒤에 붙는다. */
const joining = ({ joined }: Record_) => `The user opened work that is already under way in the mshr desktop app, and wants you to lead it from here.

It is an msh (mshr) task graph that another agent, or the user in a terminal, started in this folder. You cannot see that conversation. The graph holds what was planned, done and decided.
- Run \`msh skill\` first and follow it. Then run \`msh resume\` and \`msh status\` to see what is done and what is left.
- msh already points at this graph. Do not pass -g or -C.
- This folder may hold unfinished changes from that work or from the user. Look at them before you edit, and do not undo them.
${joined === "taken" ? `- The user says the earlier agent no longer works on this. If steps are still held by it, put them back with \`msh release <id>\` and do them again.
` : `- Leave a step alone if someone still holds it (claimed or running). If the graph changes in ways you did not cause, another agent is still leading it: stop and tell the user.
`}${APP_ONLY}`;

const planning = ({ id, text, folders, trees, review, skills }: Record_) => `The user made this request in the mshr desktop app:

<request>
${text.trim()}
</request>

Lead this work as an msh (mshr) task graph. Run \`msh skill\` first and follow it.
- Always plan a graph, even for small work: the app shows the user your progress from it. Write the graph file to ${join(workDir(id), "graph.yaml")}.
- msh already points at this request's own graph. Do not pass -g or -C.
${isLoose({ id, folders }) ? LOOSE : ""}${folders.length > 1 ? spanning(placesOf({ folders, trees })) : ""}${trees?.length ? parted(trees.map((tree) => tree.repo)) : ""}${APP_ONLY}${skills?.length ? withSkills(skills) : ""}${review ? PLAN_ONLY : ""}- When the graph is finished, end with a short report in the user's language. Name the files the user should open, if there are any.`;

/** 폴더 없이 맡긴 일. */
const LOOSE = `- The user gave no folder. You start in an empty folder that the app keeps for this request, and the user takes what they want from it. Put every file the user should get there, with names they will understand at a glance. Prefer Markdown for text, CSV for tables, PNG or SVG for pictures. Keep notes and other working files in a subfolder.
`;

/** 여러 저장소나 폴더에 걸친 일. */
const spanning = ([first, ...rest]: string[]) => `- This work may span these folders:
${[`${first} (you start here)`, ...rest].map((folder) => `  - ${folder}`).join("\n")}
  Make one graph for all of them. Set each node's cwd to the folder it works in. Paths and globs in the graph file are relative to the first folder, so write ../ paths to reach the others. Before planning, read the AGENTS.md or CLAUDE.md of every folder you will change.
`;

/** worktree에서 일할 때. */
const parted = (repos: string[]) => `- You work in a separate copy (a Git worktree) made for this request, with the user's uncommitted changes in it. The user puts the result into their own folder from the app, so leave your changes in the files: do not commit, switch branches or push unless the user asks.
- Do not edit the user's own folder: ${repos.join(", ")}. If something Git ignores is missing in the copy (build output, data), make it again, or copy it from there.
`;

/** 원래 폴더도 그새 같은 곳이 바뀌어 넣지 못했을 때. */
const clashing = (files: string[]) => `The user wants to put this work into their own folder, but they changed the same places there in the meantime. Those files in your copy now hold both versions between conflict markers:

${files.map((file) => `- ${file}`).join("\n")}

Work out what each side meant and keep both. If a file has no markers (it is binary, or one side deleted it), decide which side it should follow. Leave no conflict marker behind, then check the result the way this work was checked before. No new msh graph is needed. End with one or two sentences, in the user's language, on what you kept.`;

const withSkills = (skills: string[]) => `- The user chose these skills for this work: ${skills.join(", ")}. msh skills list says what each is for. Give each one, with \`skills: [name]\` on the node, to the steps it helps and to no others. The other skills on that list may be used too, where a step needs one.
`;

/** 계획을 먼저 보기로 했을 때. */
const PLAN_ONLY = `- The user wants to look over the plan before any work starts. Run msh plan, then end your turn: do not run msh run, claim a step or edit files. In one or two sentences, in the user's language, say how you split the work. The app starts you again when the user agrees or asks for changes.
`;

const followUp = (text: string, { review, makes }: Record_) => makes ? `The user wrote in the mshr desktop app about the new skill:

${text.trim()}

Change the draft to match. If they already saved it, write the changed one as a new draft under another name.
${SKILL_RULES}` : `The user wrote in the mshr desktop app:

${text.trim()}

${review ? `The user has not agreed to the plan yet. Change the plan to match, then stop again:
${PLAN_ONLY}` : ""}If this needs work, add it to this request's msh graph (msh patch, or a new msh plan once the graph is finished) so the user can follow it. End with a short report in the user's language.`;

const filesOf = (id: string) => join(workDir(id), "files");
/**
 * 붙인 파일을 작업의 폴더에 두고, 할 말 뒤에 그 자리를 적는다. 원래 것이 바뀌거나 사라져도 다시 읽을 수 있고,
 * 에이전트에게 이미 열어 준 폴더라 따로 허락할 것이 없다.
 */
function attach(id: string, text: string, files: string[] = []): string {
  if (!files.length) return text;
  mkdirSync(filesOf(id), { recursive: true, mode: 0o700 });
  const kept = files.map((file) => {
    const { name, ext } = parse(file);
    let to: string;
    for (let n = 1; existsSync(to = join(filesOf(id), `${name}${n > 1 ? `-${n}` : ""}${ext}`)); n++);
    copyFileSync(file, to, constants.COPYFILE_FICLONE);
    return to;
  });
  return `${text.trim()}\n\n${say("Attached files:")}\n${kept.map((file) => `- ${file}`).join("\n")}`.trim();
}

/** 대화를 여는 글. */
const begin = (record: Record_) => (record.makes ? teaching(record) : record.joined ? joining(record) : planning(record));

/** 사용자의 로그인 셸이 갖는 환경. Finder에서 연 앱은 셸 설정의 PATH와 키를 받지 못한다. */
export function loginEnv(): Promise<NodeJS.ProcessEnv> {
  const mark = `mshr${randomUUID()}`;
  return new Promise((done) => {
    const child = execFile(process.env.SHELL || "/bin/sh", ["-lic", `'${process.execPath}' -p '"${mark}"+JSON.stringify(process.env)'`], { timeout: 8000, maxBuffer: 4 << 20 }, (_, out) => {
      try {
        // 셸 설정이 다른 글을 찍을 수 있어 표시 뒤만 읽는다.
        done(JSON.parse(String(out).split(mark)[1]!.split("\n")[0]!) as NodeJS.ProcessEnv);
      } catch {
        done(process.env);
      }
    });
    child.stdin?.end();
  });
}

const alive = (process: Record_["process"]) => {
  try {
    return !!process && processStart(process.pid) === process.started;
  } catch {
    return false;
  }
};

/** 에이전트가 찍은 것에서 앱이 쓰는 것을 모은다. */
class Log {
  /** 지금 차례에 나온 것 */
  entries: Entry[] = [];
  session?: string;
  private before: Lead["talk"] = [];
  /** JSON이 아닌 줄. 에이전트가 시작하지 못하거나 죽으면 이유를 글로만 찍는다 (모르는 옵션, 오류 자취). */
  noise = "";
  setup?: Setup;
  private lines: Lines;
  constructor(path: string, private agent: AgentName) {
    this.lines = new Lines(path);
  }

  read(): this {
    for (const line of this.lines.read()) this.take(line);
    return this;
  }

  private take(line: string): void {
    if (!line.trim()) return;
    let event: { type?: string; text?: string } & Partial<Setup>;
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      this.noise = `${this.noise}${line}\n`.slice(-2000);
      return;
    }
    if (event.type === TURN) {
      this.before = [...this.talk(), ...(event.text ? [{ mine: true, text: event.text }] : [])];
      this.entries = [];
      this.noise = "";
      return;
    }
    if (event.type === SETUP) {
      this.setup = event as Setup;
      if (this.setup.state === "failed") this.before = [...this.before, { mine: false, text: failureText(this.setup.failures), failed: true }];
      return;
    }
    const read = AGENTS[this.agent].read(event);
    this.entries.push(...read);
    for (const entry of read) if (entry.kind === "session") this.session = entry.id;
  }

  /** 에이전트가 말없이 끝나면 찍은 글이라도 보인다. */
  said(running: boolean): string | undefined {
    const ended = this.last("ended");
    return ended?.text || (!running && !ended && this.noise.trim()) || this.last("said")?.text;
  }

  talk(running = false): Lead["talk"] {
    const said = this.said(running);
    return said ? [...this.before, { mine: false, text: said }] : this.before;
  }

  last<K extends Entry["kind"]>(kind: K) {
    return this.entries.findLast((e): e is Extract<Entry, { kind: K }> => e.kind === kind);
  }
}

/** 모델 목록을 다시 묻지 않는 동안. */
const MODELS_FOR = 10 * 60_000;

export class Requests {
  private logs = new Map<string, Log>();
  /** 띄우는 중인 요청. 프로세스가 생기기 전에 같은 대화를 한 번 더 띄우지 않게 한다. */
  private launching = new Set<string>();
  private dir = join(stateHome(), "desktop");
  /** 작업마다 worktree를 만지는 마지막 일. 넣는 중에 다시 시작하거나 두 번 넣지 않게 차례로 한다. */
  private turns = new Map<string, Promise<unknown>>();
  /** 에이전트마다 물어 둔 모델. 묻는 데 시간이 들어 잠시 그대로 쓴다. */
  private models = new Map<AgentName, { at: number; list: Promise<Model[]> }>();

  /** starter: 준비 명령을 돌리고 리드를 띄우는 프로그램 (lead.ts). */
  constructor(msh: string, private env: Promise<NodeJS.ProcessEnv>, private starter = process.argv[1]!) {
    mkdirSync(join(this.dir, "bin"), { recursive: true });
    // 에이전트가 부르는 msh는 언제나 이 앱의 것이다. 사용자가 msh를 깔지 않았어도 된다.
    const shim = join(this.dir, "bin", "msh");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(msh)} "$@"\n`);
    chmodSync(shim, 0o755);
    this.adopt();
  }

  /** 앱의 첫 버전이 desktop/에 따로 두던 요청을 작업으로 옮긴다. 지도는 저장소의 .mshr/graphs/에 그대로 두고 가리킨다. */
  private adopt(): void {
    for (const file of readdirSync(this.dir)) {
      const [, name, id] = /^(ask-(\d{14}-[0-9a-f]{4}))\.json$/.exec(file) ?? [];
      if (!name || !id) continue;
      try {
        const { cwd, text, at, base, end, ...lead } = JSON.parse(readFileSync(join(this.dir, file), "utf8")) as Omit<LeadFile, "base" | "end"> & { cwd: string; text: string; at: number; base?: string; end?: string };
        const trees = (tree?: string) => (tree ? { [cwd]: tree } : undefined);
        const work = saveWork({ id, folders: [cwd], text, at, graph: { root: cwd, name } });
        // 아직 도는 에이전트가 쓰고 있어도 이름만 바뀌므로 이어서 찍힌다.
        const log = join(this.dir, `${name}.jsonl`);
        if (existsSync(log)) renameSync(log, eventsOf(id));
        saveLead({ ...work, ...lead, base: trees(base), end: trees(end) });
      } catch {
        continue; // 읽지 못한 것은 그대로 둔다.
      }
      rmSync(join(this.dir, file));
    }
  }

  /** 최근 것부터. 터미널에서 만든 지도를 옮겨 온 작업에는 리드가 없다. */
  list(works = listWorks(WORKS_MAX)): Lead[] {
    return works.flatMap((work) => {
      const record = readLead(work.id, work);
      return record ? [this.lead(record)] : [];
    });
  }

  private log(record: Record_): Log {
    let log = this.logs.get(record.id);
    if (!log) this.logs.set(record.id, (log = new Log(eventsOf(record.id), record.agent)));
    return log;
  }

  private running = (record: Record_) => this.launching.has(record.id) || alive(record.process);

  private lead(record: Record_): Lead {
    // 살아 있는지 먼저 본다: 그 뒤에 읽어야 죽기 직전에 찍은 마지막 줄이 빠지지 않는다.
    const running = this.running(record);
    const log = this.log(record).read();
    const ended = log.last("ended");
    // 붙인 파일은 이름만 보인다.
    const named = (text: string) => text.replaceAll(filesOf(record.id) + sep, "");
    const { process: _, session: __, later = [], ...rest } = record;
    return {
      ...rest,
      state: running ? "working" : ended ? (ended.ok ? "done" : "failed") : "stopped",
      text: named(record.text),
      said: log.said(running),
      talk: [...log.talk(running), ...later.map((text) => ({ mine: true, text }))].map((one) => ({ ...one, text: named(one.text) })),
      doing: running ? log.last("did")?.text : undefined,
      ...(running && log.setup?.state === "running" ? { setup: log.setup.command } : {}),
    };
  }

  /** 지금 쓸 수 있는 에이전트 */
  async agents(): Promise<{ name: AgentName; ready: boolean; models: Model[] }[]> {
    const env = await this.env;
    const dirs = (env.PATH ?? "").split(delimiter);
    const ready = (name: string) => dirs.some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    return Promise.all((Object.keys(AGENTS) as AgentName[]).map(async (name) => ({ name, ready: ready(name), models: ready(name) ? await this.modelsOf(name) : [] })));
  }

  private async modelsOf(name: AgentName): Promise<Model[]> {
    const env = await this.agentEnv();
    const known = this.models.get(name);
    if (known && Date.now() - known.at < MODELS_FOR) return known.list;
    const list = AGENTS[name].models(env);
    this.models.set(name, { at: Date.now(), list });
    return list;
  }

  /** 에이전트에게 주는 환경. 앱을 다른 에이전트 안에서 열었어도 그 대화에 딸리지 않게 한다. */
  private async agentEnv(): Promise<NodeJS.ProcessEnv> {
    const { MSHR_ROOT: _, MSHR_SESSION: __, CLAUDECODE: ___, CLAUDE_CODE_ENTRYPOINT: ____, ...env } = await this.env;
    return env;
  }

  /** apart: 저장소마다 worktree를 만들어 거기서 고친다. */
  async start({ project, folders, agent, model, text: asked, files, apart, review, skills = [], web, makes }: { project?: string; folders: string[]; agent: AgentName; model?: string; text: string; files?: string[]; apart?: boolean; review?: boolean; skills?: string[]; web?: boolean; makes?: "skill" }): Promise<Lead> {
    const now = new Date();
    const id = newWorkId(now);
    // 폴더 없이 맡겼으면 결과를 둘 곳을 작업의 폴더에 만든다.
    if (!folders.length) mkdirSync(resultsOf(id), { recursive: true, mode: 0o700 });
    const at = (folders.length ? folders : [resultsOf(id)]).map(physical);
    const gone = skills.filter((name) => !findSkill(at[0]!, name, project));
    if (gone.length) {
      rmSync(workDir(id), { recursive: true, force: true });
      throw new Error(say("These skills are no longer here: {names}. Choose again.", { names: gone.join(", ") }));
    }
    const trees = apart && !makes ? await makeTrees(id, at, await this.env) : [];
    const text = attach(id, asked, files);
    const work = saveWork({ id, ...(project ? { project } : {}), folders: at, ...(trees.length ? { trees } : {}), text, at: now.getTime() });
    this.needSetup(work);
    const base = await treesOf(id, placesOf(work), await this.env, true);
    const record: Record_ = { ...work, agent, model, session: randomUUID(), ...(review ? { review } : {}), ...(skills.length ? { skills } : {}), ...(web ? { web } : {}), ...(makes ? { makes } : {}), base };
    await this.launch(record, begin(record), { said: text });
    return this.lead(record);
  }

  /** 앱 밖에서 하던 일에 리드를 붙인다. 고치던 파일이 거기 있으므로 원래 돌던 폴더에서 이어 한다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  async join(work: Work, { agent, text: asked, files, taken }: { agent: AgentName; text: string; files?: string[]; taken: boolean }): Promise<void> {
    if (readLead(work.id)) return this.say(work.id, asked, files);
    const text = attach(work.id, asked, files);
    // 폴더를 읽는 동안에도 앱에서 맡긴 일로 보이고, 그새 더 쓴 말은 later에 쌓인다.
    this.launching.add(work.id);
    try {
      saveLead({ ...work, agent, session: randomUUID(), joined: taken ? "taken" : "left" });
      const base = await treesOf(work.id, work.folders, await this.env, true);
      const record = readLead(work.id);
      if (record) await this.tell({ ...record, base }, [text, ...record.later ?? []]);
    } finally {
      this.launching.delete(work.id);
    }
  }

  /** 일이 쉬고 있으면 그때의 폴더 내용을 남긴다. 이번 차례가 끝난 뒤 처음이고 더 보낼 말이 없으면 true. 그 뒤에 사용자가 고친 것은 이 일이 바꾼 것으로 보이지 않는다. */
  async settle(id: string): Promise<boolean> {
    const resting = () => {
      const record = readLead(id);
      return record && ((record.base && !record.end) || (record.context && !record.context.end)) && !this.running(record) ? record : undefined;
    };
    const work = resting();
    if (!work) return false;
    const env = await this.env;
    const others = listWorks(WORKS_MAX).flatMap((other) => (other.id === id ? [] : readLead(other.id, other)?.context ?? []));
    const [end, context] = await Promise.all([
      work.base && !work.end ? treesOf(id, placesOf(work), env) : work.end,
      work.context && !work.context.end ? closeSpan(id, work.context, others, env) : work.context,
    ]);
    // 읽는 동안 다시 시작했을 수 있다.
    const record = (end || context) && resting();
    if (record) saveLead({ ...record, ...(end ? { end } : {}), ...(context ? { context } : {}) });
    return !!record && !!end && !record.end && !record.later?.length;
  }

  /** 따로 고친 것을 사용자의 폴더에 넣는다. 겹치는 곳이 있으면 아무것도 쓰지 않고 그 파일들을 알린다. */
  apply(id: string): Promise<Taken> {
    return this.take(id, applyTrees);
  }

  /** 따로 고친 것을 새 브랜치에 넣는다. 사용자의 폴더는 그대로다. */
  branch(id: string, title: string): Promise<Taken & { branch: string }> {
    return this.take(id, (work, env) => branchTrees(work, title, env));
  }

  /** 풀 리퀘스트로 올리기 전에 보일 것. 아무것도 만들지 않는다. */
  propose(id: string, title: string, body: string): Promise<Proposal> {
    return this.resting(id, (work, env) => propose(work, title, body, env));
  }

  publish(id: string, ask: { title: string; body: string; draft: boolean }) {
    return this.resting(id, (work, env) => publish(work, ask, env, (trees) => keepTrees(id, trees)));
  }

  extend(id: string, message: string) {
    return this.resting(id, (work, env) => extend(work, message, env, (trees) => keepTrees(id, trees)));
  }

  async openers(): Promise<Opener[]> {
    return openersIn(await this.env);
  }

  async open(app: string, folders: string[]): Promise<void> {
    await openIn(app, folders, await this.env);
  }

  /** 겹친 곳을 리드에게 풀라고 한다. 그새 겹치지 않게 됐으면 바로 넣고 그 결과를 준다. */
  async combine(id: string): Promise<Taken | undefined> {
    const { clashes } = await this.take(id, async (work, env) => {
      const caught = await catchUp(work, env);
      const record = readLead(id)!;
      saveLead({ ...record, base: baseAfter(record, record.base, caught.trees) });
      return caught;
    });
    if (!clashes.length) return this.apply(id);
    await this.wake(id, clashing(clashes));
    return undefined;
  }

  private take<T extends { trees: WorkTree[] }>(id: string, how: (work: Work, env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
    return this.resting(id, async (work, env) => {
      const taken = await how(work, env);
      keepTrees(id, taken.trees);
      return taken;
    });
  }

  /** 에이전트가 쉬는 동안, 따로 고친 것을 다룬다. */
  private resting<T>(id: string, how: (work: Work, env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
    return this.inTurn(id, async () => {
      const [work, record] = [readWork(id), readLead(id)];
      if (!work?.trees?.some((tree) => !tree.gone) || !record) throw new Error(say("Everything is already in your folder."));
      if (this.running(record)) throw new Error(say("The agents are working on this again. Try once they are done."));
      return how(work, await this.env);
    });
  }

  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.turns.set(id, turn);
    return turn;
  }

  /** 다시 시작하기 전에: 치운 worktree는 다시 만들고, 넣지 않은 것이 없으면 사용자의 지금 코드에서 시작하게 한다. */
  private renew(id: string): Promise<void> {
    return this.inTurn(id, async () => {
      const [record, env] = [readLead(id), await this.env];
      if (!record?.trees) return;
      const lost = record.trees.every(({ path, gone }) => gone || !existsSync(path));
      const trees = lost ? await makeTrees(id, record.folders, env) : await freshen(record, env);
      // 사용자의 폴더를 그대로 두기로 한 일이라, 만들지 못하면 거기서 하지 않고 멈춘다.
      if (!trees.length) throw new Error(say("{folder} is no longer a Git repository.", { folder: record.folders[0]! }));
      keepTrees(id, trees);
      const now = readLead(id)!;
      saveLead({ ...now, base: baseAfter(record, now.base, trees) });
      if (lost) this.needSetup(now);
    });
  }

  /** worktree를 새로 만들었으면, 리드를 띄울 때 준비 명령부터 돌리게 적어 둔다. */
  private needSetup(work: Work): void {
    if (setupOf(work).length) appendFileSync(eventsOf(work.id), setupLine({ state: "due" }));
  }

  /** 다 넣고 오래된 worktree를 치운다. 바뀐 코드는 원래 폴더의 것으로 계속 보인다. */
  async tidy(): Promise<void> {
    for (const { id, trees } of listWorks()) {
      if (trees?.length) await this.inTurn(id, async () => {
        const record = readLead(id);
        // 읽지 못하는 worktree는 무엇이 남았는지 알 수 없으므로 그대로 둔다.
        if (!record || this.running(record) || !await tidyTrees(record, await this.env).catch(() => false)) return;
        const back = (trees?: Trees) => trees && Object.fromEntries(placesOf(record).flatMap((place, i) => (trees[place] ? [[record.folders[i]!, trees[place]] as const] : [])));
        keepTrees(id, record.trees!.map((tree) => ({ ...tree, gone: true })));
        const now = readLead(id)!;
        saveLead({ ...now, base: back(now.base), end: back(now.end) });
      });
    }
  }

  /** 멈춘 리드를 이어서 돌린다. 돌고 있으면 msh로 알게 되므로 그대로 둔다. 앱에서 맡긴 일이 아니면 false. */
  async wake(id: string, prompt: string): Promise<boolean> {
    const record = readLead(id);
    if (!record) return false;
    if (!this.running(record)) await this.resume(record, prompt);
    return true;
  }

  /** 사용자가 계획대로 시작하라고 했다. */
  async begin(id: string): Promise<void> {
    const record = readLead(id);
    if (record?.review && !this.running(record)) await this.resume({ ...record, review: undefined }, "The user looked over the plan and agreed to it. Start the work now, and lead it to the end.");
  }

  /** 사용자가 리드에게 더 하는 말. 화면 없이 도는 에이전트는 도는 중에 말을 받지 못하므로, 그때는 적어 두고 차례가 끝나면 보낸다. */
  async say(id: string, text: string, files?: string[]): Promise<void> {
    if (!readLead(id)) return;
    const said = attach(id, text, files);
    const record = readLead(id)!;
    const later = [...record.later ?? [], said];
    if (this.running(record)) saveLead({ ...record, later });
    else await this.tell(record, later);
  }

  /** 차례가 끝난 리드에게 적어 둔 말을 보낸다. 사용자가 멈췄거나 죽은 리드는 사용자가 다시 시킬 때까지 깨우지 않는다. */
  async deliver(): Promise<void> {
    for (const work of listWorks(WORKS_MAX)) {
      const record = readLead(work.id, work);
      if (record?.later?.length && !this.running(record) && this.lead(record).state !== "stopped") await this.tell(record, record.later);
    }
  }

  private tell(record: Record_, said: string[]): Promise<void> {
    const text = said.join("\n\n");
    return this.resume({ ...record, later: undefined }, followUp(text, record), text);
  }

  private async resume(record: Record_, prompt: string, said?: string): Promise<void> {
    const { session } = this.log(record).read();
    if (session) return this.launch({ ...record, session }, prompt, { said, resume: true, again: true });
    // 대화를 열기도 전에 멈췄으면 처음부터 다시 맡긴다.
    return this.launch({ ...record, session: randomUUID() }, `${begin(record)}\n\n${prompt}`, { said, again: true });
  }

  /** 작업을 지운다. 앱 밖에서 하던 일이면 가리키던 것만 지운다. */
  remove(id: string): Promise<void> {
    return this.inTurn(id, async () => {
      const [work, record] = [readWork(id), readLead(id)];
      if (record && this.running(record)) throw new Error(say("The agents are working on this again. Try once they are done."));
      if (work) await removeWork(work, await this.env);
      this.logs.delete(id);
    });
  }

  stop(id: string): void {
    const record = readLead(id);
    if (!record?.process || !alive(record.process)) return;
    // 리드가 띄운 명령까지 함께 멈춘다 (launch의 detached가 프로세스 그룹을 만든다).
    try {
      process.kill(-record.process.pid, "SIGTERM");
    } catch (error) {
      // 그사이 끝났다. macOS는 끝났지만 아직 거두지 않은 그룹에 EPERM을 낸다.
      if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
  }

  private async launch(record: Record_, prompt: string, how: { said?: string; resume?: boolean; again?: boolean }): Promise<void> {
    this.launching.add(record.id);
    // 치워 둔 일이라도 다시 시켰으면 목록에 나온다.
    if (record.archived) amendWork(record.id, { archived: undefined });
    try {
      await this.spawn({ ...record, end: undefined }, prompt, how);
    } finally {
      this.launching.delete(record.id);
    }
  }

  /** resume: 하던 대화를 잇는다. again: 처음 맡기는 것이 아니다. */
  private async spawn(record: Record_, prompt: string, { said, resume = false, again }: { said?: string; resume?: boolean; again?: boolean }): Promise<void> {
    // 상태 폴더는 앱이 읽는 것과 같게 한다: Finder에서 연 앱은 셸 설정의 XDG_STATE_HOME을 모른다. 다르면 고른 스킬을 찾지 못한다.
    const env = await this.agentEnv();
    saveLead({ ...record, process: undefined });
    const path = eventsOf(record.id);
    appendFileSync(path, JSON.stringify({ type: TURN, at: Date.now(), text: said }) + "\n");
    const log = openSync(path, "a");
    try {
      if (again) await this.renew(record.id);
      // 그 사이 worktree가 바뀌었거나 사용자가 말을 더 했을 수 있다.
      record = readLead(record.id) ?? record;
      const { cwd, graph } = placeOfWork(record);
      const project = projectOf(record);
      const context = project && await openSpan(project, record.context, env);
      // 처음 여는 대화이거나, 그새 다른 프로젝트로 옮긴 일이다.
      if (project && context && (!resume || record.context?.project !== project.id)) prompt = `${prompt}\n\n## What this project shares\n\n${briefOf(project.name, context.dir).join("\n")}`;
      record = { ...readLead(record.id) ?? record, context };
      saveLead(record);
      const args = AGENTS[record.agent].args(record.session, resume, [workDir(record.id), ...placesOf(record).slice(1), ...(context ? [context.dir] : [])], record.model, record.web);
      const [program, given] = isPending(this.log(record).read().setup) ? [process.execPath, [this.starter, "--lead", record.id, record.agent, ...args]] : [record.agent, args];
      const child = spawn(program, given, {
        cwd,
        detached: true,
        stdio: ["pipe", log, log],
        env: { ...env, PATH: `${join(this.dir, "bin")}${delimiter}${env.PATH ?? ""}`, MSHR_GRAPH: graph, MSHR_STATE_DIR: stateHome(), MSHR_DESKTOP: "1", MSHR_WEB: record.web ? "1" : "", MSHR_LANGUAGE: locale ?? "en", ...AGENTS[record.agent].env },
      });
      await new Promise<void>((done, fail) => child.once("spawn", done).once("error", fail));
      child.on("error", () => {});
      child.stdin!.on("error", () => {});
      child.stdin!.end(prompt);
      child.unref();
      saveLead({ ...(readLead(record.id) ?? record), process: { pid: child.pid!, started: processStart(child.pid!) } });
    } catch (error) {
      appendFileSync(path, `${say("Could not start {agent}: {why}", { agent: record.agent, why: (error as Error).message })}\n`);
      throw error;
    } finally {
      closeSync(log);
    }
  }
}
