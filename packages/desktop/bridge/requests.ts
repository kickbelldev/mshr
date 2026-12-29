/**
 * 앱에서 맡긴 일. 요청 하나가 작업(core의 works.ts) 하나이고, 화면 없이 도는 리드 에이전트가 하나 붙는다.
 * 작업의 폴더를 앱이 먼저 만들므로 계획이 생기기 전에도 목록에 보이고, 한 폴더에 여러 일을 맡겨도 서로 덮지 않는다.
 *
 * 에이전트는 앱이 닫혀도 계속 돈다. 그래서 상태는 기억해 두지 않고 작업의 폴더에서 다시 읽는다:
 * lead.json은 리드가 누구이고 어느 프로세스인지, lead.jsonl은 에이전트가 찍은 것 그대로다.
 * 무엇을 맡겼고 어느 프로젝트의 일인지는 work.json에 있다. 자주 바뀌는 lead.json과 나눠, 도는 중에 작업을 옮겨도 서로 덮지 않는다.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, appendFileSync, chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { findSkill, listWorks, newWorkId, physical, processStart, readWork, replaceFile, saveWork, stateHome, workDir, workGraph, type Work } from "@mshr/core";
import { AGENTS, type AgentName, type Entry } from "./agents.js";
import { treesOf, type Trees } from "./changes.js";

interface LeadFile {
  agent: AgentName;
  session: string;
  /** 마지막으로 띄운 프로세스. PID가 재사용됐는지 시작 시각으로 가린다. */
  process?: { pid: number; started: string };
  /** 리드가 도는 동안 사용자가 더 쓴 말. 이번 차례가 끝나면 보낸다. */
  later?: string[];
  /** 사용자가 계획을 먼저 보기로 했고, 아직 시작하라고 하지 않았다. */
  review?: boolean;
  /** 앱 밖에서 하던 일을 이어받았다. taken: 사용자가 먼저 하던 에이전트의 몫까지 가져오라고 했다. */
  joined?: "left" | "taken";
  /** 맡길 때와, 일이 끝나 쉬고 있을 때의 폴더마다의 내용(changes.ts의 treesOf). 도는 동안에는 end가 없다. */
  base?: Trees;
  end?: Trees;
  /** 사용자가 이 일에 쓰라고 고른 스킬. 어느 작업에 줄지는 리드가 정한다. */
  skills?: string[];
  /** 새 스킬을 써 달라는 요청. 그래프를 만들지 않고 초안 하나를 쓴다. */
  makes?: "skill";
}
type Record_ = Work & LeadFile;

/** 작업의 지도가 있는 자리. */
export const placeOfWork = ({ id, folders, graph }: Work): { cwd: string; graph: string } => (graph ? { cwd: graph.root, graph: graph.name } : { cwd: folders[0]!, graph: workGraph(id) });

export interface Lead extends Omit<Record_, "process" | "session" | "later"> {
  /** working: 돌고 있다. done, failed: 할 말을 마치고 끝났다. stopped: 중간에 멈췄다. */
  state: "working" | "done" | "failed" | "stopped";
  /** 가장 최근에 한 말. 끝났으면 마지막 보고나 실패 이유. */
  said?: string;
  /** 사용자가 한 말과, 차례마다 리드가 마지막으로 한 말. */
  talk: { mine: boolean; text: string }[];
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

const planning = ({ id, text, folders, review, skills }: Record_) => `The user made this request in the mshr desktop app:

<request>
${text.trim()}
</request>

Lead this work as an msh (mshr) task graph. Run \`msh skill\` first and follow it.
- Always plan a graph, even for small work: the app shows the user your progress from it. Write the graph file to ${join(workDir(id), "graph.yaml")}.
- msh already points at this request's own graph. Do not pass -g or -C.
${folders.length > 1 ? spanning(folders) : ""}${APP_ONLY}${skills?.length ? withSkills(skills) : ""}${review ? PLAN_ONLY : ""}- When the graph is finished, end with a short report in the user's language.`;

/** 여러 저장소나 폴더에 걸친 일. */
const spanning = ([first, ...rest]: string[]) => `- This work may span these folders:
${[`${first} (you start here)`, ...rest].map((folder) => `  - ${folder}`).join("\n")}
  Make one graph for all of them. Set each node's cwd to the folder it works in. Paths and globs in the graph file are relative to the first folder, so write ../ paths to reach the others. Before planning, read the AGENTS.md or CLAUDE.md of every folder you will change.
`;

const withSkills = (skills: string[]) => `- The user chose these skills for this work: ${skills.join(", ")}. msh skills list says what each is for. Give each one, with \`skills: [name]\` on the node, to the steps it helps and to no others. Do not use skills the user did not choose.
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

/** 로그를 이어서 읽는다. 에이전트가 줄을 다 쓰기 전이면 남겨 뒀다가 다음에 읽는다. */
class Log {
  /** 지금 차례에 나온 것 */
  entries: Entry[] = [];
  session?: string;
  private before: Lead["talk"] = [];
  /** JSON이 아닌 줄. 에이전트가 시작하지 못하거나 죽으면 이유를 글로만 찍는다 (모르는 옵션, 오류 자취). */
  noise = "";
  private at = 0;
  private rest = "";
  constructor(private path: string, private agent: AgentName) {}

  read(): this {
    let file: number;
    try {
      file = openSync(this.path, "r");
    } catch {
      return this;
    }
    const chunk = Buffer.alloc(1 << 16);
    const parts: Buffer[] = [];
    for (let n; (n = readSync(file, chunk, 0, chunk.length, this.at)) > 0; this.at += n) parts.push(Buffer.from(chunk.subarray(0, n)));
    closeSync(file);
    const lines = (this.rest + Buffer.concat(parts).toString("latin1")).split("\n");
    this.rest = lines.pop()!;
    // 여러 바이트 글자가 읽은 자리에서 끊길 수 있어 줄이 다 모인 뒤에 푼다.
    for (const line of lines) this.take(Buffer.from(line, "latin1").toString("utf8"));
    return this;
  }

  private take(line: string): void {
    if (!line.trim()) return;
    let event: { type?: string; text?: string };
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

export class Requests {
  private logs = new Map<string, Log>();
  /** 띄우는 중인 요청. 프로세스가 생기기 전에 같은 대화를 한 번 더 띄우지 않게 한다. */
  private launching = new Set<string>();
  private dir = join(stateHome(), "desktop");

  constructor(msh: string, private env: Promise<NodeJS.ProcessEnv>) {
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
        if (existsSync(log)) renameSync(log, this.file(id, "jsonl"));
        this.save({ ...work, ...lead, base: trees(base), end: trees(end) });
      } catch {
        continue; // 읽지 못한 것은 그대로 둔다.
      }
      rmSync(join(this.dir, file));
    }
  }

  private file = (id: string, kind: "json" | "jsonl") => join(workDir(id), `lead.${kind}`);

  /** 최근 것부터. 터미널에서 만든 지도를 옮겨 온 작업에는 리드가 없다. */
  list(works = listWorks(WORKS_MAX)): Lead[] {
    return works.flatMap((work) => {
      const record = this.record(work.id, work);
      return record ? [this.lead(record)] : [];
    });
  }

  private record(id: string, work = readWork(id)): Record_ | undefined {
    try {
      return work && { ...(JSON.parse(readFileSync(this.file(id, "json"), "utf8")) as LeadFile), ...work };
    } catch {
      return undefined;
    }
  }

  /** 리드의 것만 적는다. 작업이 어느 프로젝트의 것인지는 그새 바뀌었을 수 있다. */
  private save({ id, agent, session, process, later, review, joined, base, end, skills, makes }: Record_): void {
    replaceFile(this.file(id, "json"), JSON.stringify({ agent, session, process, later, review, joined, skills, makes, base, end } satisfies LeadFile, null, 1) + "\n");
  }

  private log(record: Record_): Log {
    let log = this.logs.get(record.id);
    if (!log) this.logs.set(record.id, (log = new Log(this.file(record.id, "jsonl"), record.agent)));
    return log;
  }

  private running = (record: Record_) => this.launching.has(record.id) || alive(record.process);

  private lead(record: Record_): Lead {
    // 살아 있는지 먼저 본다: 그 뒤에 읽어야 죽기 직전에 찍은 마지막 줄이 빠지지 않는다.
    const running = this.running(record);
    const log = this.log(record).read();
    const ended = log.last("ended");
    const { process: _, session: __, later = [], ...rest } = record;
    return {
      ...rest,
      state: running ? "working" : ended ? (ended.ok ? "done" : "failed") : "stopped",
      said: log.said(running),
      talk: [...log.talk(running), ...later.map((text) => ({ mine: true, text }))],
      doing: running ? log.last("did")?.text : undefined,
    };
  }

  /** 지금 쓸 수 있는 에이전트 */
  async agents(): Promise<{ name: AgentName; ready: boolean }[]> {
    const dirs = ((await this.env).PATH ?? "").split(delimiter);
    const ready = (name: string) => dirs.some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    return (Object.keys(AGENTS) as AgentName[]).map((name) => ({ name, ready: ready(name) }));
  }

  async start({ project, folders, agent, text, review, skills = [], makes }: { project?: string; folders: string[]; agent: AgentName; text: string; review?: boolean; skills?: string[]; makes?: "skill" }): Promise<Lead> {
    const now = new Date();
    const at = folders.map(physical);
    const gone = skills.filter((name) => !findSkill(at[0]!, name, project));
    if (gone.length) throw new Error(`These skills are no longer here: ${gone.join(", ")}. Choose again.`);
    const base = await treesOf(at, await this.env);
    const work = saveWork({ id: newWorkId(now), ...(project ? { project } : {}), folders: at, text, at: now.getTime() });
    const record: Record_ = { ...work, agent, session: randomUUID(), ...(review ? { review } : {}), ...(skills.length ? { skills } : {}), ...(makes ? { makes } : {}), base };
    await this.launch(record, begin(record), { said: text });
    return this.lead(record);
  }

  /** 앱 밖에서 하던 일에 리드를 붙인다. 고치던 파일이 거기 있으므로 원래 돌던 폴더에서 이어 한다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  async join(work: Work, { agent, text, taken }: { agent: AgentName; text: string; taken: boolean }): Promise<void> {
    if (this.record(work.id)) return this.say(work.id, text);
    // 폴더를 읽는 동안에도 앱에서 맡긴 일로 보이고, 그새 더 쓴 말은 later에 쌓인다.
    this.launching.add(work.id);
    try {
      this.save({ ...work, agent, session: randomUUID(), joined: taken ? "taken" : "left" });
      const base = await treesOf(work.folders, await this.env);
      const record = this.record(work.id);
      if (record) await this.tell({ ...record, base }, [text, ...record.later ?? []]);
    } finally {
      this.launching.delete(work.id);
    }
  }

  /** 일이 쉬고 있으면 그때의 폴더 내용을 남긴다. 그 뒤에 사용자가 고친 것은 이 일이 바꾼 것으로 보이지 않는다. */
  async settle(id: string): Promise<void> {
    const resting = () => {
      const record = this.record(id);
      return record?.base && !record.end && !this.running(record) ? record : undefined;
    };
    const folders = resting()?.folders;
    const end = folders && await treesOf(folders, await this.env);
    // 읽는 동안 다시 시작했을 수 있다.
    const record = end && resting();
    if (record) this.save({ ...record, end });
  }

  /** 멈춘 리드를 이어서 돌린다. 돌고 있으면 msh로 알게 되므로 그대로 둔다. 앱에서 맡긴 일이 아니면 false. */
  async wake(id: string, prompt: string): Promise<boolean> {
    const record = this.record(id);
    if (!record) return false;
    if (!this.running(record)) await this.resume(record, prompt);
    return true;
  }

  /** 사용자가 계획대로 시작하라고 했다. */
  async begin(id: string): Promise<void> {
    const record = this.record(id);
    if (record?.review && !this.running(record)) await this.resume({ ...record, review: undefined }, "The user looked over the plan and agreed to it. Start the work now, and lead it to the end.");
  }

  /** 사용자가 리드에게 더 하는 말. 화면 없이 도는 에이전트는 도는 중에 말을 받지 못하므로, 그때는 적어 두고 차례가 끝나면 보낸다. */
  async say(id: string, text: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    const later = [...record.later ?? [], text];
    if (this.running(record)) this.save({ ...record, later });
    else await this.tell(record, later);
  }

  /** 차례가 끝난 리드에게 적어 둔 말을 보낸다. 사용자가 멈췄거나 죽은 리드는 사용자가 다시 시킬 때까지 깨우지 않는다. */
  async deliver(): Promise<void> {
    for (const work of listWorks(WORKS_MAX)) {
      const record = this.record(work.id, work);
      if (record?.later?.length && !this.running(record) && this.lead(record).state !== "stopped") await this.tell(record, record.later);
    }
  }

  private tell(record: Record_, said: string[]): Promise<void> {
    const text = said.join("\n\n");
    return this.resume({ ...record, later: undefined }, followUp(text, record), text);
  }

  private async resume(record: Record_, prompt: string, said?: string): Promise<void> {
    const { session } = this.log(record).read();
    if (session) return this.launch({ ...record, session }, prompt, { said, resume: true });
    // 대화를 열기도 전에 멈췄으면 처음부터 다시 맡긴다.
    return this.launch({ ...record, session: randomUUID() }, `${begin(record)}\n\n${prompt}`, { said });
  }

  stop(id: string): void {
    const record = this.record(id);
    if (!record?.process || !alive(record.process)) return;
    // 리드가 띄운 명령까지 함께 멈춘다 (launch의 detached가 프로세스 그룹을 만든다).
    process.kill(-record.process.pid, "SIGTERM");
  }

  private async launch(record: Record_, prompt: string, how: { said?: string; resume?: boolean }): Promise<void> {
    this.launching.add(record.id);
    try {
      await this.spawn({ ...record, end: undefined }, prompt, how);
    } finally {
      this.launching.delete(record.id);
    }
  }

  private async spawn(record: Record_, prompt: string, { said, resume = false }: { said?: string; resume?: boolean }): Promise<void> {
    // 상태 폴더는 앱이 읽는 것과 같게 한다: Finder에서 연 앱은 셸 설정의 XDG_STATE_HOME을 모른다. 다르면 고른 스킬을 찾지 못한다.
    const { MSHR_ROOT: _, MSHR_SESSION: __, CLAUDECODE: ___, CLAUDE_CODE_ENTRYPOINT: ____, ...env } = await this.env;
    this.save({ ...record, process: undefined });
    const path = this.file(record.id, "jsonl");
    appendFileSync(path, JSON.stringify({ type: TURN, at: Date.now(), text: said }) + "\n");
    const log = openSync(path, "a");
    try {
      const { cwd, graph } = placeOfWork(record);
      const child = spawn(record.agent, AGENTS[record.agent].args(record.session, resume, [workDir(record.id), ...record.folders.slice(1)]), {
        cwd,
        detached: true,
        stdio: ["pipe", log, log],
        env: { ...env, PATH: `${join(this.dir, "bin")}${delimiter}${env.PATH ?? ""}`, MSHR_GRAPH: graph, MSHR_STATE_DIR: stateHome(), MSHR_DESKTOP: "1" },
      });
      await new Promise<void>((done, fail) => child.once("spawn", done).once("error", fail));
      child.on("error", () => {});
      child.stdin!.on("error", () => {});
      child.stdin!.end(prompt);
      child.unref();
      this.save({ ...record, process: { pid: child.pid!, started: processStart(child.pid!) } });
    } catch (error) {
      appendFileSync(path, `Could not start ${record.agent}: ${(error as Error).message}\n`);
      throw error;
    } finally {
      closeSync(log);
    }
  }
}
