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
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deriveState, endGroup, physical, Store, stopRun, type StopResult } from "@mshr/core";
import { amendWork, briefOf, findSkill, listProjects, listWorks, makeTrees, newWorkId, placeOfWork, placesOf, readWork, removeWork, resultsOf, saveWork, stateHome, toolAsks, unappliedBrief, workDir, worktreeAsk, type Project, type ToolAsk, type Work } from "@mshr/project";
import type { Apart } from "@mshr/settings";
import type { Env } from "../../lib/env.js";
import { changedAt } from "../../lib/lines.js";
import { isAlive, runningNow } from "../../lib/processes.js";
import { locale, say } from "../../lib/words.js";
import { AGENTS, type AgentName } from "../agent/agents.js";
import { hookCommand, toolHooks, type ToolHooks } from "../agent/tool-hook.js";
import { closeSpan, openSpan, projectOf } from "../context/span.js";
import { trackUnapplied } from "../context/unapplied.js";
import { isReached } from "../work/cost.js";
import { treesOf } from "../work/folders.js";
import { adoptFirst } from "./adopt.js";
import { attach, namesOnly } from "./attach.js";
import { Copies } from "./copies.js";
import { eventsOf, readLead, saveLead, type Record_ } from "./lead-file.js";
import { costLine, LeadLog, turnLine, type Talk } from "./log.js";
import { AGREED, followUp, GO_ON, MOVE_ON, moved, opening, rerunning } from "./prompts.js";
import { isPending } from "./setup.js";
import { isUnheard } from "./unheard.js";
import { whereToWork } from "./where-to-work.js";

export interface Lead extends Omit<Record_, "process" | "session" | "later" | "halted" | "held"> {
  /** working: 돌고 있다. done, failed: 할 말을 마치고 끝났다. stopped: 중간에 멈췄다. */
  state: "working" | "done" | "failed" | "stopped";
  /** 가장 최근에 한 말. 끝났으면 마지막 보고나 실패 이유. */
  said?: string;
  /** 나눈 말 전부. 부르면 그때 기록을 처음부터 읽는다. 목록에는 필요 없다. */
  talk: () => Talk;
  /** 리드를 시작하기 전에 돌리고 있는 준비 명령 */
  setup?: string;
  /** 지금 하는 일 */
  doing?: string;
  /** 지금까지 든 비용 (달러). 상한을 정한 일에만 있고, 도는 차례의 것은 들지 않는다. */
  spent?: number;
  /** 비용 상한에 닿아, 올리기 전에는 더 시킬 수 없다. waits: 그래서 전하지 못한 말이 있다. */
  capped?: { waits: boolean };
  /** 에이전트가 연결된 도구를 쓰려고 사용자의 답을 기다린다. 리드가 쉬는 동안에도 msh가 띄운 에이전트가 물을 수 있다. */
  asking?: ToolAsk[];
}

/** 새로 맡기는 일. apart: 저장소마다 worktree를 만들어 거기서 고칠지. auto면 리드가 정한다. schedule: 이 일을 맡긴 예약. limit: 비용 상한 (달러). */
interface Ask { project?: string; folders: string[]; agent: AgentName; model?: string; text: string; files?: string[]; apart?: Apart; review?: boolean; skills?: string[]; web?: boolean; makes?: "skill"; schedule?: string; limit?: number }

/** 멈추라고 한 리드가 하던 대화를 적고 자기가 띄운 명령을 거둘 동안. 넘으면 바로 끝낸다. */
const LEAD_GRACE_MS = 5000;

/** 차례를 마친 리드가 켜 둔 셸만 남기고 이만큼 말이 없으면 끝낸다. claude가 스스로 기다리는 시간과 같다. */
const LEFT_ON_MS = 10 * 60_000;

/** 목록에 두는 작업 수. 오래된 것부터 뺀다. */
export const WORKS_MAX = 200;

export class Leads {
  private logs = new Map<string, LeadLog>();
  /** 띄우는 중인 요청. 프로세스가 생기기 전에 같은 대화를 한 번 더 띄우지 않게 한다. */
  private launching = new Set<string>();
  private starting = 0;
  private dir = join(stateHome(), "desktop");
  /** 따로 고치는 일의 worktree. 넘기는 일(features/handover)도 이것의 차례를 지킨다. */
  readonly copies: Copies;

  /** starter: 준비 명령을 돌리고 리드를 띄우는 프로그램 (launch.ts). 에이전트가 부르는 훅(ask-tool.ts)도 이것이다. */
  constructor(private msh: string, private env: Promise<Env>, private starter = process.argv[1]!) {
    mkdirSync(join(this.dir, "bin"), { recursive: true });
    // 에이전트가 부르는 msh는 언제나 이 앱의 것이다. 사용자가 msh를 깔지 않았어도 된다.
    const shim = join(this.dir, "bin", "msh");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(msh)} "$@"\n`);
    chmodSync(shim, 0o755);
    adoptFirst(this.dir);
    this.copies = new Copies(env, this.running);
  }

  /** 일을 맡기거나 worktree를 만지는 중이다. 지금 꺼지면 하다 만 것이 남는다. 도는 에이전트는 따로 도는 프로그램이라 여기에 들지 않는다. */
  get busy(): boolean {
    return this.starting > 0 || this.launching.size > 0 || this.copies.busy;
  }

  /** 최근 것부터. 터미널에서 만든 지도를 옮겨 온 작업에는 리드가 없다. */
  list(works = listWorks(WORKS_MAX)): Lead[] {
    const projects = listProjects();
    return works.flatMap((work) => {
      const record = readLead(work.id, work);
      return record ? [this.lead(record, projects)] : [];
    });
  }

  private log(record: Record_): LeadLog {
    let log = this.logs.get(record.id);
    if (!log) this.logs.set(record.id, (log = new LeadLog(eventsOf(record.id), record.agent)));
    return log;
  }

  /** 리드가 worktree로 옮겨 달라고 하고 차례를 마쳤다. 곧 거기서 이어서 시작하므로 쉬는 것이 아니다. 계획을 먼저 보기로 했으면 사용자가 시작하라고 할 때 옮긴다. */
  private moving(record: Record_): boolean {
    return !record.review && !record.halted && !!worktreeAsk(record) && !!this.log(record).latest(false).last("ended")?.ok && !this.reached(record);
  }

  private running = (record: Record_) => this.launching.has(record.id) || isAlive(record.process);

  private lead(record: Record_, projects?: Project[]): Lead {
    // 살아 있는지 먼저 본다: 그 뒤에 읽어야 죽기 직전에 찍은 마지막 줄이 빠지지 않는다.
    const running = this.running(record);
    const log = this.log(record).latest(running);
    const ended = log.last("ended");
    const named = (text: string) => namesOnly(record.id, text);
    const { process: _, session: __, later = [], halted, held, ...rest } = record;
    const asking = toolAsks(record, projects);
    const spent = record.limit === undefined ? undefined : this.log(record).whole().spent;
    return {
      ...rest,
      state: running || this.moving(record) ? "working" : ended?.ok ? "done" : ended && !halted && !ended.capped ? "failed" : "stopped",
      text: named(record.text),
      said: log.said(running),
      talk: () => [...this.log(record).whole().talk(running), ...later.map((text) => ({ mine: true, text }))].map((one) => ({ ...one, text: named(one.text) })),
      doing: running ? log.last("did")?.text : undefined,
      ...(running && log.setup?.state === "running" ? { setup: log.setup.command } : {}),
      ...(asking.length ? { asking } : {}),
      ...(spent === undefined ? {} : { spent }),
      ...(!running && spent !== undefined && isReached(record.limit, spent) ? { capped: { waits: later.length > 0 || !!held } } : {}),
    };
  }

  async start(ask: Ask): Promise<Lead> {
    this.starting++;
    try {
      return await this.open(ask);
    } finally {
      this.starting--;
    }
  }

  private async open({ project, folders, agent, model, text: asked, files, apart, review, skills = [], web, makes, schedule, limit }: Ask): Promise<Lead> {
    // 예약은 폴더를 고른 지 한참 뒤에 시작한다.
    const lost = folders.filter((folder) => !existsSync(folder));
    if (lost.length) throw new Error(say("Could not find these folders: {names}", { names: lost.join(", ") }));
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
    const trees = apart === true && !makes ? await makeTrees(id, at, await this.env) : [];
    const text = attach(id, asked, files);
    const work = saveWork({ id, ...(project ? { project } : {}), folders: at, ...(trees.length ? { trees } : {}), ...(apart === "auto" && folders.length && !makes ? { apart } : {}), text, at: now.getTime(), ...(schedule ? { schedule } : {}), ...(limit && AGENTS[agent].cost ? { limit } : {}) });
    this.copies.needSetup(work);
    const base = await treesOf(id, placesOf(work), await this.env, true);
    const record: Record_ = { ...work, agent, model, session: randomUUID(), ...(review ? { review } : {}), ...(skills.length ? { skills } : {}), ...(web ? { web } : {}), ...(makes ? { makes } : {}), base };
    await this.launch(record, opening(record), { said: text });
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
    if (record && context) await this.track(id);
    return !!record && !!end && !record.end && !record.later?.length && !this.moving(record);
  }

  private tracking: Promise<unknown> = Promise.resolve();
  /** 이 일의 컨텍스트에서, 코드보다 앞서간 노트를 다시 가린다. 한 파일에 적으므로 차례로 한다. 못 해도 일은 그대로 간다. */
  track(id: string): Promise<void> {
    const turn = this.tracking.then(async () => {
      const project = listProjects().find((project) => project.id === readLead(id)?.context?.project);
      if (project) await trackUnapplied(project, listWorks().flatMap((work) => readLead(work.id, work) ?? []), await this.env);
    }).catch(() => {});
    this.tracking = turn;
    return turn;
  }

  /** 멈춘 리드를 이어서 돌린다. 돌고 있으면 msh로 알게 되므로 그대로 둔다. 앱에서 맡긴 일이 아니면 false. */
  async wake(id: string, prompt: string): Promise<boolean> {
    const counting = this.count(id);
    if (counting) await counting;
    const record = readLead(id);
    if (!record) return false;
    if (this.running(record)) return true;
    if (this.reached(record)) this.hold(id, prompt);
    else await this.resume(record, prompt);
    return true;
  }

  /** 지금 전할 수 없는 말을 적어 둔다. */
  private hold(id: string, prompt: string): void {
    const record = readLead(id);
    if (record) saveLead({ ...record, held: [record.held, prompt].filter(Boolean).join("\n\n") });
  }

  /** 사용자가 이 태스크들을 그대로 다시 돌리라고 했다. 리드의 차례를 기다리지 않고 바로 돌리고, 리드에게는 끝까지 이끌라고 한다. */
  async rerun(id: string, nodes: string[]): Promise<void> {
    const record = readLead(id);
    if (!record) return;
    const given = await this.env;
    const env = this.envOf(record, given, await this.hooks(given));
    await new Promise<void>((done, fail) => execFile(process.execPath, [this.msh, "rerun", ...nodes], { cwd: placeOfWork(record).cwd, env, timeout: 30_000 }, (error, _, why) => (error ? fail(new Error(why.trim() || error.message)) : done())));
    const now = readLead(id);
    if (now && this.running(now)) this.hold(id, rerunning(nodes));
    else await this.wake(id, rerunning(nodes));
  }

  /** 사용자가 비용 상한을 올리거나(undefined면 없애고), 멈춘 데서 이어서 하게 한다. 계획을 보고 시작하기로 한 일은 시작하라고 할 때까지 기다린다. */
  async raise(id: string, limit: number | undefined): Promise<void> {
    amendWork(id, { limit });
    const counting = this.count(id);
    if (counting) await counting;
    const record = readLead(id);
    if (!record || this.running(record) || this.reached(record)) return;
    if (record.later?.length) await this.tell(record, record.later);
    else if (record.held) await this.resume(record);
    else if (!record.review) await this.resume(record, GO_ON);
  }

  private reached(record: Record_): boolean {
    return record.limit !== undefined && isReached(record.limit, this.log(record).whole().spent);
  }

  private counting = new Map<string, Promise<void>>();
  /** 상한을 정한 일의 리드가 쉬고 있는데 끝맺지 못한 차례의 비용을 모르면, 알아보고 적는다. 셀 것이 없으면 기다릴 것도 없다. */
  private count(id: string): Promise<void> | undefined {
    const record = readLead(id);
    if (!record || record.limit === undefined || this.running(record)) return undefined;
    const { counted, session } = this.log(record).whole();
    if (counted || !session) return undefined;
    const asked = this.counting.get(id);
    if (asked) return asked;
    const ask = async () => {
      const usd = await AGENTS[record.agent].cost?.(session, placeOfWork(record).cwd, await this.env);
      const now = readLead(id);
      if (now && !this.running(now)) appendFileSync(eventsOf(id), costLine(session, usd));
    };
    const counting = ask().finally(() => this.counting.delete(id));
    this.counting.set(id, counting);
    return counting;
  }

  /** 사용자가 계획대로 시작하라고 했다. */
  async begin(id: string): Promise<void> {
    const counting = this.count(id);
    if (counting) await counting;
    const record = readLead(id);
    if (record?.review && !this.running(record) && !this.reached(record)) await this.resume({ ...record, review: undefined }, AGREED);
  }

  /** 사용자가 리드에게 더 하는 말. 화면 없이 도는 에이전트는 도는 중에 말을 받지 못하므로, 그때는 적어 두고 차례가 끝나면 보낸다. */
  async say(id: string, text: string, files?: string[]): Promise<void> {
    if (!readLead(id)) return;
    const said = attach(id, text, files);
    const counting = this.count(id);
    if (counting) await counting;
    const record = readLead(id);
    if (!record) return;
    const later = [...record.later ?? [], said];
    if (this.running(record) || this.reached(record)) saveLead({ ...record, later });
    else await this.tell(record, later);
  }

  /** 차례를 마치고도, 켜 둔 셸(개발 서버 등)이 남아 끝나지 않는 리드를 끝낸다. 그래야 끝난 일로 보이고 더 시킬 수 있다. */
  async sweep(): Promise<void> {
    for (const work of listWorks(WORKS_MAX)) {
      const record = readLead(work.id, work);
      if (!record?.process || !isAlive(record.process) || changedAt(eventsOf(work.id)) > Date.now() - LEFT_ON_MS) continue;
      const log = this.log(record).whole();
      // 서브에이전트가 끝나면 다시 말하기 시작하므로, 마지막으로 한 것이 차례를 마친 것이어야 한다.
      const over = log.entries.findLast(({ kind }) => kind === "said" || kind === "did" || kind === "ended")?.kind === "ended";
      if (over && !log.last("behind")?.agents && !toolAsks(work).length) await endGroup(record.process.pid, LEAD_GRACE_MS);
    }
  }

  /** 차례가 끝난 리드에게 적어 둔 말을 보낸다. 사용자가 멈췄거나 죽은 리드와 비용 상한에 닿은 리드는 사용자가 다시 시킬 때까지 깨우지 않는다. */
  async deliver(): Promise<void> {
    for (const work of listWorks(WORKS_MAX)) {
      // 전할 말이 없어도, 멈춘 일에 든 비용은 바로 알아 둔다.
      const counting = this.count(work.id);
      if (counting) await counting;
      const record = readLead(work.id);
      if (!record || record.halted || !(record.later?.length || record.held || this.moving(record)) || this.running(record) || this.reached(record) || this.lead(record).state === "stopped") continue;
      if (record.later?.length) await this.tell(record, record.later);
      else if (this.moving(record)) await this.resume(record, MOVE_ON);
      else if (isUnheard(new Store(placeOfWork(record).cwd, placeOfWork(record).graph || null))) await this.resume(record);
      // 도는 동안 msh로 들었다.
      else saveLead({ ...record, held: undefined });
    }
  }

  private tell(record: Record_, said: string[]): Promise<void> {
    const text = said.join("\n\n");
    return this.resume({ ...record, later: undefined }, followUp(text, record), text);
  }

  /** 전하지 못했던 말(held)이 있으면 그 말부터 한다. */
  private async resume({ held, ...record }: Record_, next?: string, said?: string): Promise<void> {
    const prompt = [held, next].filter(Boolean).join("\n\n");
    const { session } = this.log(record).whole();
    if (session) return this.launch({ ...record, session }, prompt, { said, resume: true, again: true });
    // 대화를 열기도 전에 멈췄으면 처음부터 다시 맡긴다.
    return this.launch({ ...record, session: randomUUID() }, `${opening(record)}\n\n${prompt}`, { said, again: true });
  }

  /** 작업을 지운다. 앱 밖에서 하던 일이면 가리키던 것만 지운다. */
  remove(id: string): Promise<void> {
    return this.copies.inTurn(id, async () => {
      const [work, record] = [readWork(id), readLead(id)];
      if (record && this.running(record)) throw new Error(say("The agents are working on this again. Try once they are done."));
      // 지우고 나면 그 코드가 들어갔는지 알 수 없다.
      await this.track(id);
      if (work) await removeWork(work, await this.env);
      this.logs.delete(id);
    });
  }

  /**
   * 사용자가 이 일을 멈췄다: 리드와, 리드가 시작해 따로 도는 태스크까지 모두 끝낸다. 리드가 먼저다: 살아 있으면 멈춘 태스크를 다시 돌릴 수 있다.
   * 끝내지 못한 것이 있으면 ended가 false이고, 알 수 있는 태스크는 left에 있다. 이어서 하라고 하면 리드가 msh run으로 이어 간다.
   */
  async stop(id: string): Promise<{ ended: boolean; left: StopResult["left"] }> {
    // 띄우는 중이면 멈출 프로세스가 아직 없다.
    while (this.launching.has(id)) await sleep(50);
    // 다시 시작하는 것(renew)과 지우는 것은 다 멈출 때까지 기다린다.
    return this.copies.inTurn(id, async () => {
      const record = readLead(id);
      if (!record) return { ended: true, left: [] };
      const lead = isAlive(record.process) ? record.process : undefined;
      if (lead || record.later?.length || worktreeAsk(record)) saveLead({ ...record, halted: true });
      // 리드가 띄운 명령까지 함께 끝낸다 (launch의 detached가 프로세스 그룹을 만든다).
      const gone = !lead || await endGroup(lead.pid, LEAD_GRACE_MS);
      // 끝난 프로세스를 거둘 때까지는 아직 도는 것으로 보인다.
      for (const until = Date.now() + 1000; gone && isAlive(lead) && Date.now() < until; ) await sleep(25);
      const { cwd, graph } = placeOfWork(record);
      const { left, worker, warning } = await stopRun(new Store(cwd, graph || null));
      return { ended: gone && !left.length && worker === undefined && warning === undefined, left };
    });
  }

  private hooks = (env: Env) => toolHooks(hookCommand([process.execPath, resolve(this.starter), "--ask-tool"]), env);

  /** 리드와, 이 일의 그래프를 만지는 msh에 줄 환경. hooks: msh가 띄울 에이전트도 도구를 쓰기 전에 묻게 한다 (core의 launchOf). */
  private envOf(record: Record_, env: Env, hooks: ToolHooks): Env {
    return { ...env, PATH: `${join(this.dir, "bin")}${delimiter}${env.PATH ?? ""}`, MSHR_GRAPH: placeOfWork(record).graph, MSHR_STATE_DIR: stateHome(), MSHR_DESKTOP: "1", MSHR_WEB: record.web ? "1" : "", MSHR_LANGUAGE: locale ?? "en", MSHR_WORK: record.id, MSHR_CLAUDE_HOOKS: hooks.claude ?? "", MSHR_CODEX_HOOKS: hooks.codex ?? "" };
  }

  /**
   * 사용자가 이 태스크만 멈췄다. 리드와 나머지는 계속 돈다. 이미 끝났으면 거절한다.
   * handed: 리드의 서브에이전트가 하던 것이다. 결과는 이제 받지 않지만, 서브에이전트는 리드가 msh wait로 듣고 끝낸다.
   */
  async stopTask(id: string, node: string): Promise<{ ended: boolean; handed: boolean }> {
    const record = readLead(id);
    if (!record) return { ended: true, handed: false };
    const { cwd, graph } = placeOfWork(record);
    const store = new Store(cwd, graph || null);
    const handed = deriveState(store.events()).nodes.get(node)?.status === "claimed";
    const { left } = await stopRun(store, [node], "user");
    return { ended: !left.length, handed };
  }

  private async launch(record: Record_, prompt: string, how: { said?: string; resume?: boolean; again?: boolean }): Promise<void> {
    this.launching.add(record.id);
    // 치워 둔 일이라도 다시 시켰으면 목록에 나온다.
    if (record.archived) amendWork(record.id, { archived: undefined });
    try {
      await this.spawn({ ...record, end: undefined, halted: undefined }, prompt, how);
    } finally {
      this.launching.delete(record.id);
    }
  }

  /** resume: 하던 대화를 잇는다. again: 처음 맡기는 것이 아니다. */
  private async spawn(record: Record_, prompt: string, { said, resume = false, again }: { said?: string; resume?: boolean; again?: boolean }): Promise<void> {
    // 상태 폴더는 앱이 읽는 것과 같게 한다: Finder에서 연 앱은 셸 설정의 XDG_STATE_HOME을 모른다. 다르면 고른 스킬을 찾지 못한다.
    const env = await this.env;
    saveLead({ ...record, process: undefined });
    const path = eventsOf(record.id);
    appendFileSync(path, turnLine(said));
    const log = openSync(path, "a");
    try {
      const left = again && await this.copies.renew(record.id);
      // 그 사이 worktree가 바뀌었거나 사용자가 말을 더 했을 수 있다.
      record = readLead(record.id) ?? record;
      const { cwd } = placeOfWork(record);
      const where = left ? moved(record) : await whereToWork(record, listWorks(WORKS_MAX).flatMap((work) => readLead(work.id, work) ?? []), this.running, env);
      if (where) prompt = `${prompt}\n\n${where}`;
      const project = projectOf(record);
      const context = project && await openSpan(project, record.context, env);
      const known = resume && record.context?.project === project?.id;
      record = { ...readLead(record.id) ?? record, context };
      saveLead(record);
      if (project && context) {
        await this.track(record.id);
        // 처음 여는 대화이거나, 그새 다른 프로젝트로 옮긴 일이면 모두 알린다. 아니면 그새 달라지는 것만.
        const brief = known ? unappliedBrief(project, context.dir, record.id) : briefOf(project, record.id);
        if (brief.length) prompt = `${prompt}\n\n## What this project shares\n\n${brief.join("\n")}`;
      }
      const hooks = await this.hooks(env);
      const args = AGENTS[record.agent].args(record.session, resume, [workDir(record.id), ...placesOf(record).slice(1), ...(context ? [context.dir] : [])], {
        cwd, model: record.model, web: record.web, left: record.limit === undefined ? undefined : record.limit - this.log(record).whole().spent, hooks: hooks[record.agent],
      });
      const [program, given] = isPending(this.log(record).whole().setup) ? [process.execPath, [this.starter, "--lead", record.id, record.agent, ...args]] : [record.agent, args];
      const child = spawn(program, given, {
        cwd,
        detached: true,
        stdio: ["pipe", log, log],
        env: { ...this.envOf(record, env, hooks), ...AGENTS[record.agent].env },
      });
      await new Promise<void>((done, fail) => child.once("spawn", done).once("error", fail));
      child.on("error", () => {});
      child.stdin!.on("error", () => {});
      child.stdin!.end(prompt);
      child.unref();
      saveLead({ ...(readLead(record.id) ?? record), process: runningNow(child.pid!) });
    } catch (error) {
      appendFileSync(path, `${say("Could not start {agent}: {why}", { agent: record.agent, why: (error as Error).message })}\n`);
      throw error;
    } finally {
      closeSync(log);
    }
  }
}
