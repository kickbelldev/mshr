import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkAssignment, claimNext, type AgentTask } from "./agent.js";
import { transition } from "./assign.js";
import { finishCommands, mshCommand, talkCommands } from "./commands.js";
import { awaitsAnswer } from "./message-log.js";
import { resultFile, writeUpstream } from "./exec.js";
import { MODEL_TIERS, type ModelTier } from "./model.js";
import { readNotes } from "./notes.js";
import type { PluginSetup } from "./plugin-setup.js";
import { buildPrompt, routeOf, stepLine } from "./runners.js";
import { upper } from "./upper.js";
import type { TimedEvent } from "./events.js";
import { eventsSincePlan } from "./plan.js";
import { deriveState, type GraphState, type StrayWorker } from "./state.js";
import type { Store } from "./store.js";
import { isActive, type ClientWorker } from "./worker-log.js";

/**
 * 클라이언트 커넥터: 리드가 일하는 클라이언트(Claude Code, Codex 등)의 기능으로 리드 몫 agent 노드를 처리한다.
 * msh가 백그라운드에서 claude -p / codex exec를 띄우는 대신, 리드가 노드마다 그 클라이언트의 서브에이전트를 띄운다.
 * 그래서 작업이 클라이언트 화면에 보이고, 사람이 중간에 보고 끼어들 수 있다.
 *
 * 코어는 클라이언트를 모른다: 배정과 프롬프트(이 파일), 모델 등급(model.ts)까지만 맡는다.
 * 서브에이전트를 띄우는 모양과 설치 파일은 커넥터 패키지(@mshr/claude-code, @mshr/codex, @mshr/antigravity, @mshr/t3code)가 이 인터페이스로 구현한다.
 */
export interface ClientConnector {
  readonly name: string;
  /** 한 줄 설명 (msh connect 목록). */
  readonly description: string;
  /**
   * 이 클라이언트가 자기 셸(에이전트가 부르는 명령)에 남기는 환경 변수. 하나라도 값이 있으면 그 클라이언트 안에서 도는 것으로 본다
   * (MSHR_CLIENT가 없을 때 msh next --all, msh connect가 클라이언트를 알아보는 데 쓴다). 클라이언트를 알아보는 지식은 커넥터에만 둔다.
   */
  readonly envMarkers: readonly string[];
  /**
   * 노드 하나를 서브에이전트로 넘길 때 리드가 쓸 값. 보통 그 클라이언트의 도구 인자 모양
   * (Claude Code면 Agent 도구의 subagent_type, model, description, prompt).
   */
  dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown>;
  /** msh connect <name>이 프로젝트에 쓰는 파일 (프로젝트 루트 기준 경로 → 내용). 서브에이전트 정의 등. */
  setupFiles(): Record<string, string>;
  /**
   * 이 클라이언트가 설치하는 mshr 플러그인 폴더와 거기 싣는 서브에이전트 정의.
   * 클라이언트마다 같은 agents/ 폴더를 다른 형식으로 읽어서(Claude Code와 Antigravity 모두 agents/*.md) 정의가 있는
   * 클라이언트는 폴더를 따로 쓸 수 있다. scripts/bundle.mjs가 <dir>/agents/를 통째로 agents()로 다시 만든다.
   * 플러그인을 등록한 세션에서 리드가 --subagent로 고를 수 있다.
   */
  readonly plugin?: PluginFolder;
  /** msh setup이 이 앱에 mshr 플러그인을 설치하는 법. 플러그인을 설치할 앱이 따로 없는 커넥터(T3 Code)에는 없다. */
  readonly pluginSetup?: PluginSetup;
  /** 리드가 이 클라이언트에서 노드를 넘기는 방법 (msh connect가 보여 준다). */
  readonly guide: string;
  /** msh next --all 결과에 붙는 한 줄: 지금 받은 작업들을 어떻게 넘길지 (n: 작업 수). */
  hint(n: number): string;
  /**
   * 넘긴 뒤 리드가 기다리는 법과, 넘기기가 거절됐을 때 할 일. 없으면 clientWaitHint (슬롯이 빌 때까지 들고 있다가 msh wait).
   * 클라이언트가 리드를 깨워 주는 경우(T3 Code)처럼 공통 안내가 맞지 않을 때만 준다.
   */
  readonly waitHint?: string;
  /**
   * 리드가 자식이 끝나야 깨어나는 클라이언트 (T3 Code). 작업자가 리드의 답을 기다리면 둘 다 멈추므로,
   * 작업을 돌려놓고 끝내게 한다. 답이 오면 다음 작업자가 이어받는다.
   */
  readonly leadSleeps?: boolean;
}

/** Shared instructions for the lead after claiming host tasks. */
export const clientWaitHint = "If a spawn is refused, keep its dispatch until a slot opens. If all slots are busy, wait for a subagent to finish. Otherwise run msh wait.";
export const clientFinishHint = "Each subagent finishes its node with msh done. If it stops while it still holds the node, use the done or fail command in its task prompt with that task's claim token. Supply the required JSON when the prompt requests it.";

/** 스스로 가져간 작업이면 어느 서브에이전트인지 리드가 알아볼 이름. 클라이언트 화면에는 처음 맡은 작업의 이름으로 있다. */
export const startedFor = (step: string | undefined): string => (step === undefined ? "" : ` you started for ${step}`);

/** 새 작업자를 띄우기 전에 이전 서브에이전트를 멈추라는 안내. msh는 서브에이전트가 살아 있는지 보거나 멈출 수 없다. */
export function stopEarlierWorker(worker: StrayWorker): string {
  return `A ${worker.client} subagent${startedFor(worker.startedAs)} was given this node at ${worker.claimedAt} and its assignment was taken back before it reported. If it is still running, stop it before you start this one, or wait for it to end if your client cannot stop it. Otherwise both change the same files.`;
}

/** 편집으로 배정을 거둔 직후의 안내 (리드 몫만: 멤버에게는 그 터미널에 직접 알린다). */
export function stopReleasedWork(released: readonly { id: string; startedAs?: string }[]): string {
  return `Work on ${released.map(({ id, startedAs }) => `${id}${startedAs ? ` (by the subagent${startedFor(startedAs)})` : ""}`).join(", ")} may still be going on: msh cannot stop a subagent of your client. Stop it now, or wait for it to end if your client cannot stop it, before anyone else starts on the same files.`;
}

/** 사용자가 앱에서 멈춘 작업을 리드에게 알리는 말. worker: 그 작업을 하던 서브에이전트. */
export function stoppedByUser(id: string, worker?: StrayWorker): string {
  return `The user stopped this step in the mshr app.${worker ? ` If its ${worker.client} subagent${startedFor(worker.startedAs)} is still running, stop it now.` : ""} msh run leaves it stopped. Do not rerun, replace or redo this step unless the user asks; then ${mshCommand(`rerun ${id}`)}. Go on with the steps that do not need it.`;
}

/** 넘긴 서브에이전트가 스스로 다음 작업을 가져갈 때 리드가 알아야 할 것 (msh next --all --more). */
export const clientMoreHint = "These subagents may take more ready steps on their own, so each keeps its slot until it ends. msh status shows which subagent has a step it took (started for ...). If one ends while it holds such a step, msh task <id> prints that step's done and fail commands.";

export function clientGuide(name: string, intro: string, dispatch: string, setup: string, wait: string = clientWaitHint): string {
  return [
    intro,
    "",
    "1. msh run, then msh wait.",
    `2. When an agent node is ready: msh next --all --client ${name} --limit <free slots> --json`,
    `3. ${dispatch}`,
    `4. ${wait}`,
    `5. ${clientFinishHint}`,
    "",
    setup,
  ].join("\n");
}

/**
 * 노드 하나를 맡는 서브에이전트 정의의 본문 (커넥터마다 정의 파일 형식은 달라도 지시는 같다).
 * 서브에이전트가 받는 작업(프롬프트) 자체에 할 일과 끝내는 명령이 다 들어 있으니, 여기서는 지켜야 할 규칙만 말한다.
 */
export const STEP_AGENT_INSTRUCTIONS = `You run one step of a task graph managed by msh (mshr). The task is the whole job:
the instruction, the results of the steps it depends on, and how to finish. If you were given an msh task command instead, run it first: it prints the task.

- Do only this step. Other steps run at the same time in the same directory, so change only the files this step needs.
- Run only the msh commands the task lists: msh ask, tell, answer and inbox to talk to the lead and to other steps, and msh done or msh fail at the end.
- When a decision is missing, ask the lead with msh ask instead of guessing. Do not ask the user yourself.
- Finish with msh done or msh fail even if the work turned out to be trivial. Until you do, later steps wait.
- If msh done hands you another step, do it the same way. Never look for more work yourself.
- Keep your final reply short: the same summary you passed to msh done, for each step you did.
`;

export interface PluginFolder {
  /** 저장소 루트 기준 플러그인 폴더 (plugin, plugin-antigravity). */
  dir: string;
  /** agents/ 기준 파일 이름 → 내용. */
  agents(): Record<string, string>;
}

export type SubagentMap = Partial<Record<ModelTier, string>>;
export type SubagentChoice = string | SubagentMap;

/** A single agent type applies to all tasks. Tier maps may omit any tier. */
export function parseSubagent(raw: string): SubagentChoice {
  if (!raw.trim()) throw new Error("--subagent needs a subagent type");
  if (!raw.includes("=")) return raw.trim();
  const map: SubagentMap = {};
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf("=");
    if (separator < 0) throw new Error(`--subagent expected tier=name, got "${entry.trim()}"`);
    const key = entry.slice(0, separator).trim();
    const tier = MODEL_TIERS.find(t => t === key);
    if (!tier) throw new Error(`--subagent unknown tier "${key}" (expected ${MODEL_TIERS.join(", ")})`);
    const name = entry.slice(separator + 1).trim();
    if (!name) throw new Error(`--subagent needs a name for ${tier}`);
    if (map[tier] !== undefined) throw new Error(`--subagent repeats tier ${tier}`);
    map[tier] = name;
  }
  return map;
}

export function pickSubagent(choice: SubagentChoice | undefined, tier: ModelTier): string | undefined {
  if (!choice) return undefined;
  return typeof choice === "string" ? choice : choice[tier] ?? choice.default;
}

export interface DispatchContext {
  /** 프로젝트 루트 (절대 경로). 커넥터가 설치된 정의 파일이 있는지 볼 때 쓴다. */
  root: string;
  /**
   * 리드가 고른 서브에이전트 종류 (msh next --all --subagent). 지금 세션에 어떤 종류가 등록됐는지는 클라이언트만 알고
   * msh는 알 수 없다 (플러그인 등록은 세션마다 다르다). 그래서 msh는 짐작하지 않고, 리드가 자기 도구 목록에서 본 이름을 받는다.
   * 종류 하나 또는 모델 등급별 종류를 지정한다.
   */
  subagent?: SubagentChoice;
  provider?: string;
  leadClient?: string;
  env?: NodeJS.ProcessEnv;
  msh?: string;
  /** T3 workflows need a complete provider/model selection for each agent step. */
  includeSelection?: boolean;
  onNotice?: (message: string) => void;
}

/** 서브에이전트에게 넘길 노드 하나. */
export interface ClientTask {
  id: string;
  /** 클라이언트 화면의 작업 이름: 노드의 title, 없으면 지시문 첫 줄. 한 줄로 줄인 것. */
  title: string;
  /** 노드의 model (등급 또는 모델 이름). 없으면 default. */
  model?: string;
  /** 이 배정의 claim 토큰. 서브에이전트가 끝내지 못하고 멈췄을 때 리드가 이것으로 대신 끝낸다. */
  claim: string;
  /** 서브에이전트가 할 일 전부. 끝에 이 배정을 끝내는 msh done/fail 명령이 들어 있다. */
  prompt: string;
  /**
   * prompt를 대신하는 짧은 말: 어느 작업인지와, prompt를 꺼내는 msh 명령. 리드가 띄우는 서브에이전트에는 이것을 준다.
   * 리드는 넘기는 말을 한 글자씩 다시 써야 하므로, prompt를 그대로 주면 작업마다 몇 초와 천 토큰쯤이 더 든다.
   */
  brief: string;
  /** 이 노드의 이전 서브에이전트를 먼저 멈추라는 안내 (리드에게만. 프롬프트에는 넣지 않는다). */
  stopFirst?: string;
  team?: string;
  role?: string;
}

export type ClaimedClientTask = ClientTask & { releaseCommand: string };
export type DispatchedClientTask = Omit<ClaimedClientTask, "prompt" | "brief"> & { dispatch: Record<string, unknown>; notices?: string[] };

export interface ClaimForClientOptions {
  /** 한 번에 가져갈 최대 개수. 없으면 준비된 리드 몫 전부. */
  limit?: number;
  /** 서브에이전트마다 끝낸 뒤 스스로 더 가져가도 되는 작업 수 (next-step.ts). 없으면 하나만 하고 끝난다. */
  more?: number;
}

/**
 * 리드 몫으로 준비된 agent 노드를 모두 claim하고, 노드마다 서브에이전트에게 줄 작업을 만든다.
 * 한 번에 준비된 노드들은 서로 기다리지 않으므로 한꺼번에 병렬로 넘겨도 된다.
 * claim은 리드의 것이고 클라이언트 이름이 붙는다: msh wait는 그동안 idle로 보지 않고, 리드는 토큰으로 대신 끝낼 수 있다.
 */
export function claimForClient(store: Store, client: string, opts?: ClaimForClientOptions): ClaimedClientTask[];
export function claimForClient(store: Store, connector: ClientConnector, opts: ClaimForClientOptions & { ctx: DispatchContext }): DispatchedClientTask[];
export function claimForClient(store: Store, client: string | ClientConnector, opts: ClaimForClientOptions & { ctx?: DispatchContext } = {}): ClaimedClientTask[] | DispatchedClientTask[] {
  if (typeof client === "string") {
    return collectClientTasks(store, client, { limit: opts.limit, more: opts.more }, false, (_raw, task) => task);
  }
  return collectClientTasks(store, client.name, { limit: opts.limit, more: opts.more }, client.leadSleeps === true, (_raw, task) => dispatchTask(client, task, opts.ctx!));
}

/** 작업을 끝낸 서브에이전트가 스스로 가져가는 배정 (고르는 규칙은 next-step.ts). 이미 떠 있으므로 띄울 값은 없고 새 작업의 프롬프트만 준다. */
export function claimContinuing(store: Store, worker: ClientWorker, id: string): ClaimedClientTask | undefined {
  const claim = { limit: 1, only: id, more: worker.more - 1, worker: { id: worker.id, startedAs: worker.startedAs } };
  return collectClientTasks(store, worker.client, claim, false, (_raw, task) => task)[0];
}

/** Single dispatch also preserves the lead's task description from the same claim. */
export function claimOneForClient(store: Store, connector: ClientConnector, opts: { only?: string; ctx: DispatchContext }): (AgentTask & DispatchedClientTask) | null {
  const [task] = collectClientTasks(store, connector.name, { limit: 1, only: opts.only }, connector.leadSleeps === true, (raw, claimed) => ({
    ...raw, ...dispatchTask(connector, claimed, opts.ctx),
  }));
  return task ?? null;
}

interface ClientClaim {
  limit?: number;
  only?: string;
  /** 이 배정을 끝낸 뒤 더 가져가도 되는 작업 수. */
  more?: number;
  worker?: { id: string; startedAs: string };
}

function collectClientTasks<T>(store: Store, client: string, claim: ClientClaim, leadSleeps: boolean, prepare: (raw: AgentTask, task: ClaimedClientTask) => T): T[] {
  const { limit = Infinity, only, more = 0, worker } = claim;
  const claimed: AgentTask[] = [];
  const tasks: T[] = [];
  try {
    while (tasks.length < limit) {
      const raw = claimNext(store, { client, only, ...(worker ? { worker } : { more }) });
      if (!raw) break;
      claimed.push(raw);
      tasks.push(prepare(raw, clientTask(store, raw, leadSleeps, more)));
    }
  } catch (e) {
    // Undo every claim from this call, including a task whose prompt or dispatch failed.
    release(store, claimed);
    throw e;
  }
  return tasks;
}

function dispatchTask(connector: ClientConnector, task: ClaimedClientTask, ctx: DispatchContext): DispatchedClientTask {
  const notices: string[] = [];
  const dispatch = connector.dispatch(task, {
    ...ctx,
    onNotice(message) {
      notices.push(message);
      ctx.onNotice?.(message);
    },
  });
  const { prompt: _prompt, brief: _brief, ...claim } = task;
  return { ...claim, dispatch, ...(notices.length ? { notices } : {}) };
}

/** 이번 호출에서 잡은 배정을 푼다. 그 사이 다른 배정이 됐으면(토큰이 다르면) 그대로 둔다. */
function release(store: Store, tasks: { id: string; claim?: string }[]): void {
  const claims = tasks.flatMap(({ id, claim }) => claim ? [{ id, claim }] : []);
  if (claims.length) transition(store, { type: "revoke", claims, reason: "could not hand over to the client" });
}

/** claim한 노드를 서브에이전트용 작업으로 (스스로 msh done/fail로 끝내는 프롬프트). */
function clientTask(store: Store, task: AgentTask, leadSleeps: boolean, more: number): ClaimedClientTask {
  if (!task.claim) throw new Error(`${task.id}: no claim to hand over`);
  // cwd와 model은 claim 때 지시문과 함께 확정한 값(task)을 쓴다. 지금 그래프를 다시 읽지 않는다.
  const resultPath = resultFile(store, task.id, task.claim);
  // 지난 시도의 결과 파일이 남아 있으면 서브에이전트가 그것을 그대로 넘길 수 있다.
  if (task.result) rmSync(resultPath, { force: true });
  // 서브에이전트는 노드의 cwd(프로젝트 밖일 수도 있다)에서, 다른 MSHR_GRAPH를 물려받은 채로 부를 수 있다: -C와 -g를 박는다.
  const target = { root: store.root, graph: store.graph ?? "main", resultPath };
  const finish = { ...finishCommands(task, { ...target, next: more > 0 })!, more };
  const talk = { ...talkCommands(task, target, leadSleeps)!, leadSleeps };
  const upstreamPath = join(store.runDir(task.id), `upstream-${task.claim}.json`);
  if (task.upstream.some((dep) => dep.result !== undefined)) writeUpstream(upstreamPath, task.upstream);
  const prompt = buildPrompt({
    id: task.id,
    ...(task.title ? { title: titleOf(task) } : {}),
    instruction: task.instruction,
    upstream: task.upstream,
    upstreamPath,
    note: task.note,
    edited: task.edited,
    messages: task.messages,
    skills: task.skills,
    shared: upper.shared(store)?.brief,
    roleNotes: task.role ? { [task.role]: readNotes(store, task.role) } : undefined,
    cwd: resolve(store.root, task.cwd ?? "."),
    ...(task.result ? { result: { describe: task.result, path: resultPath } } : {}),
    finish,
    talk,
  });
  writeFileSync(promptFile(store, task.id, task.claim), prompt);
  return {
    id: task.id,
    title: titleOf(task),
    claim: task.claim,
    brief: [
      stepLine(task.id, task.title ? titleOf(task) : undefined),
      "Your whole task is kept in msh: what to do, the results you need, and how to finish. Run this command first, then do what it prints:",
      mshCommand(`task ${task.id} --claim ${task.claim}`, target.graph, store.root),
    ].join("\n"),
    releaseCommand: mshCommand(`release ${task.id} --claim ${task.claim}`, store.graph ?? "main", store.root),
    ...(task.model ? { model: task.model } : {}),
    prompt,
    ...(task.earlierWorker ? { stopFirst: stopEarlierWorker(task.earlierWorker) } : {}),
    ...(task.team ? { team: task.team } : {}),
    ...(task.role ? { role: task.role } : {}),
  };
}

const promptFile = (store: Store, id: string, claim: string) => join(store.runDir(id), `task-${claim}.md`);

/** brief를 받은 서브에이전트가 꺼내는 할 일. 그 배정을 아직 쥐고 있을 때만 준다. 넘긴 배정이 아니면 undefined. */
export function handedPrompt(store: Store, id: string, claim: string): string | undefined {
  checkAssignment(deriveState(store.events()), id, { claim }, "fail");
  const path = promptFile(store, id, claim);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * 서브에이전트 이름. 모든 커넥터가 같은 모양을 쓴다: 사람은 title로 알아보고, 리드는 앞의 id를 msh 명령에 넣는다.
 */
export function subagentTitle(task: Pick<ClientTask, "id" | "title">): string {
  return task.title && task.title !== task.id ? `msh ${task.id}: ${task.title}` : `msh ${task.id}`;
}

function titleOf(task: Pick<AgentTask, "title" | "instruction">): string {
  const named = task.title?.replace(/\s+/g, " ").trim();
  const first = named || (task.instruction.split("\n").find((l) => l.trim() !== "")?.trim() ?? "");
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

/** 준비됐지만 아직 아무도 쥐지 않은 리드 몫 agent 노드. 답을 기다리며 돌려놓은 것은 뺀다. */
export function readyLeadNodes(state: GraphState): string[] {
  const { graph, nodes } = state;
  if (!graph) return [];
  return [...nodes].filter(([id, ns]) => ns.status === "ready" && !awaitsAnswer(state, id) && routeOf(graph, graph.nodes[id]!).kind === "lead").map(([id]) => id);
}

/**
 * 리드가 준비된 노드를 남겨 두고 넘겼고, 그때 일하던 서브에이전트가 하나도 끝나지 않았는가.
 * msh는 클라이언트의 서브에이전트 자리 수를 모르므로, 남겨 둔 노드를 자리가 다 찼다는 표시로 읽는다.
 * 이어서 다음 작업을 가져간 서브에이전트는 자리를 비운 것이 아니다. 스스로 가져간 배정은 리드가 자리를 보고 넘긴 것이 아니므로 표시로 읽지 않는다.
 */
export function clientSlotsFull(state: GraphState, events: TimedEvent[]): boolean {
  if (!clientWorking(state)) return false;
  const current = eventsSincePlan(events);
  const lastClaim = current.map((e) => e.type === "claim" && e.client !== undefined && !e.worker).lastIndexOf(true);
  if (lastClaim < 0) return false;
  const then = deriveState(events.slice(0, events.length - current.length + lastClaim + 1));
  return readyLeadNodes(then).length > 0 && [...then.workers.keys()].every((id) => isActive(state.workers.get(id)));
}

/** 클라이언트 서브에이전트가 일하고 있거나 다음 작업을 찾고 있는가 (msh wait가 idle로 보지 않는다). */
export function clientWorking(state: GraphState): boolean {
  return [...state.workers.values()].some((w) => isActive(w));
}
