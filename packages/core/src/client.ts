import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { claimNext, type AgentTask } from "./agent.js";
import { readNotes } from "./notes.js";
import { buildPrompt } from "./runners.js";
import { shellQuote } from "./terminal.js";
import { deriveState, type GraphState } from "./state.js";
import type { Store } from "./store.js";

export { CLIENT_TIERS, MODEL_TIERS, modelChoice, type ModelChoice, type ModelTier } from "./model.js";

/**
 * 클라이언트 커넥터: 리드가 일하는 클라이언트(Claude Code, Codex 등)의 기능으로 agent 노드를 처리한다.
 * msh가 백그라운드에서 claude -p / codex exec를 띄우는 대신, 리드가 노드마다 그 클라이언트의 서브에이전트를 띄운다.
 * 그래서 작업이 클라이언트 화면에 보이고, 사람이 중간에 보고 끼어들 수 있다.
 *
 * 코어는 클라이언트를 모른다. 커넥터 패키지(@mshr/claude-code, @mshr/codex)가 이 인터페이스를 구현한다.
 */
export interface ClientConnector {
  readonly name: string;
  /** 한 줄 설명 (msh connect 목록). */
  readonly description: string;
  /**
   * 노드 하나를 서브에이전트로 넘길 때 리드가 쓸 값. 보통 그 클라이언트의 도구 인자 모양
   * (Claude Code면 Agent 도구의 subagent_type, model, description, prompt).
   */
  dispatch(task: ClientTask, ctx: DispatchContext): Record<string, unknown>;
  /** msh connect <name>이 프로젝트에 쓰는 파일 (프로젝트 루트 기준 경로 → 내용). 서브에이전트 정의 등. */
  setupFiles(): Record<string, string>;
  /** 리드가 이 클라이언트에서 노드를 넘기는 방법 (msh connect가 보여 준다). */
  readonly guide: string;
  /** msh next --all 결과에 붙는 한 줄: 지금 받은 작업들을 어떻게 넘길지 (n: 작업 수). */
  hint(n: number): string;
}

export interface DispatchContext {
  /** 프로젝트 루트 (절대 경로). 커넥터가 설치된 정의 파일이 있는지 볼 때 쓴다. */
  root: string;
}

/** 서브에이전트에게 넘길 노드 하나. */
export interface ClientTask {
  id: string;
  /** 지시문 첫 줄을 줄인 것 (클라이언트 화면의 작업 이름). */
  title: string;
  /** 노드의 model (등급 또는 모델 이름). 없으면 default. */
  model?: string;
  /** 이 배정의 claim 토큰 (프롬프트의 msh done/fail --claim에 들어 있다). */
  claim?: string;
  /** 서브에이전트에게 그대로 줄 프롬프트. 끝에 msh done/fail을 부르라는 지시가 들어 있다. */
  prompt: string;
  team?: string;
  role?: string;
}

/** 클라이언트 서브에이전트에게 준 claim의 기본 기한 (분). 지나면 노드가 다시 ready가 된다. */
export const DEFAULT_LEASE_MINUTES = 60;

export interface ClaimAllOptions {
  /** claim한 쪽 이름 (msh status에 보인다). 예: claude-code. */
  as?: string;
  /** 기한 (분). 0이면 기한 없음. */
  leaseMinutes?: number;
  /** 한 번에 가져갈 최대 개수. */
  limit?: number;
  /** 서브에이전트가 부를 msh 명령 (이름 있는 그래프면 "msh -g <name>"). 앞에 MSHR_ROOT가 붙는다. */
  msh?: string;
}

/**
 * 리드 몫으로 준비된 agent 노드를 모두 claim하고, 노드마다 서브에이전트에게 줄 프롬프트를 만든다.
 * 서로 의존하지 않는 노드들이므로 한꺼번에 병렬로 넘겨도 된다.
 */
export function claimForClient(store: Store, opts: ClaimAllOptions = {}): ClientTask[] {
  const minutes = opts.leaseMinutes ?? DEFAULT_LEASE_MINUTES;
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error(`lease must be a number of minutes (0 for no limit), got ${opts.leaseMinutes}`);
  releaseExpired(store);
  const until = minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : undefined;
  const tasks: ClientTask[] = [];
  const limit = opts.limit ?? Infinity;
  try {
    while (tasks.length < limit) {
      const task = claimNext(store, { owner: "client", ...(opts.as ? { as: opts.as } : {}), ...(until ? { until } : {}) });
      if (!task) break;
      try {
        tasks.push(clientTask(store, task, opts.msh ?? defaultMsh(store)));
      } catch (e) {
        release(store, [task]);
        throw e;
      }
    }
  } catch (e) {
    // 중간에 실패하면 이번 호출에서 잡은 배정을 모두 돌려놓는다: 호출자는 토큰을 받지 못했으니 아무도 끝낼 수 없다.
    release(store, tasks);
    throw e;
  }
  return tasks;
}

/** 이번 호출에서 잡은 claim을 토큰으로 푼다 (그 사이 다른 배정이 됐으면 그대로). */
function release(store: Store, tasks: { id: string; claim?: string }[]): void {
  const held = tasks.filter((t) => t.claim);
  if (held.length === 0) return;
  store.withLock(() =>
    store.append({ type: "release", ids: held.map((t) => t.id), reason: "could not hand over", tokens: Object.fromEntries(held.map((t) => [t.id, t.claim!])) }),
  );
}

/** 이 저장소의 그래프를 가리키는 msh 명령. */
function defaultMsh(store: Store): string {
  // 기본 그래프도 -g main으로 적는다 (서브에이전트 환경의 MSHR_GRAPH가 다른 그래프를 가리켜도 이 그래프로).
  return `msh -g ${shellQuote(store.graph ?? "main")}`;
}

/** claim한 노드를 서브에이전트용 작업으로 (msh done/fail로 끝내는 프롬프트). */
export function clientTask(store: Store, task: AgentTask, msh = defaultMsh(store)): ClientTask {
  // cwd와 model은 claim 때 지시문과 함께 확정한 값(task)을 쓴다. 지금 그래프를 다시 읽지 않는다.
  // 결과 파일은 배정마다 따로: 기한이 지나 넘어간 뒤 이전 담당자가 늦게 써도 새 담당자의 결과를 덮지 않는다.
  const resultPath = join(store.runDir(task.id), task.claim ? `result-${task.claim.slice(0, 12)}.json` : "result.json");
  // 지난 시도의 결과 파일이 남아 있으면 서브에이전트가 그것을 그대로 넘길 수 있다.
  if (task.result) rmSync(resultPath, { force: true });
  // 서브에이전트가 노드의 cwd(프로젝트 밖일 수도 있다)에서 msh를 불러도 이 그래프를 찾게 MSHR_ROOT를 붙인다.
  const command = `MSHR_ROOT=${shellQuote(store.root)} ${msh}`;
  const prompt = buildPrompt({
    id: task.id,
    instruction: task.instruction,
    upstream: task.upstream,
    note: task.note,
    roleNotes: task.role ? { [task.role]: readNotes(store, task.role) } : undefined,
    cwd: resolve(store.root, task.cwd ?? "."),
    ...(task.result ? { result: { describe: task.result, path: resultPath } } : {}),
    finish: { msh: command, ...(task.claim ? { claim: task.claim } : {}) },
  });
  return {
    id: task.id,
    title: titleOf(task.instruction),
    ...(task.claim ? { claim: task.claim } : {}),
    ...(task.model ? { model: task.model } : {}),
    prompt,
    ...(task.team ? { team: task.team } : {}),
    ...(task.role ? { role: task.role } : {}),
  };
}

function titleOf(instruction: string): string {
  const first = instruction.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

/** 클라이언트 서브에이전트가 쥐고 있는 노드가 있는가 (msh wait가 idle로 보지 않는다). */
export function clientWorking(state: GraphState): boolean {
  return [...state.nodes.values()].some((ns) => ns.status === "claimed" && ns.claimOwner === "client");
}

/** 기한이 지난 claim을 풀어 다시 ready로. 푼 노드 id. */
export function releaseExpired(store: Store, now = Date.now()): string[] {
  // claim·완료와 같은 잠금: 완료 판정 도중에 풀리지 않게.
  return store.withLock(() => releaseExpiredLocked(store, now));
}

function releaseExpiredLocked(store: Store, now: number): string[] {
  const state = deriveState(store.events());
  const expired = [...state.nodes].filter(([, ns]) => ns.status === "claimed" && ns.claimUntil !== undefined && Date.parse(ns.claimUntil) <= now);
  if (expired.length === 0) return [];
  // 토큰을 함께 남긴다: 다른 프로세스가 먼저 풀고 다시 넘긴 claim을 이 해제가 늦게 풀지 않게.
  const tokens = Object.fromEntries(expired.map(([id, ns]) => [id, ns.claimToken ?? ""]));
  store.append({ type: "release", ids: expired.map(([id]) => id), reason: "claim expired (the subagent did not call msh done in time)", tokens });
  return expired.map(([id]) => id);
}
