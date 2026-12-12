import { limitSummary } from "./summary-limit.js";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, createWriteStream, existsSync, fstatSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { fileChunks } from "./file-chunks.js";
import { availableParallelism } from "node:os";
import { basename, resolve } from "node:path";
import { hashOutputs, sha256, sha256File } from "./hash.js";
import { cacheLookup } from "./cache-reuse.js";
import { missReasons, readKeyRecord, writeKeyRecord } from "./explain.js";
import { budgetUse, overBudget } from "./budget.js";
import { deriveState, launchable, upstreamOf, type Upstream, type GraphState } from "./state.js";
import { currentPlan } from "./plan.js";
import type { Store } from "./store.js";
import type { Event, TimedEvent } from "./events.js";
import { readNotes } from "./notes.js";
import { detectTouched } from "./members.js";
import { applyWorktree, ensureWorktree, isolationOf, keptRef, retireWorktree, sharePaths, syncWorktree, worktreePath } from "./worktree.js";
import { agentSummary, buildPrompt, DEFAULT_RUNNER_MAX, resolveNodeRunner } from "./runners.js";
import type { NodeSpec } from "./types.js";
import { patchGraph, StaleGraph } from "./patch.js";
import { budgetRecorded, heldForList, nextReshape, planOps, skipReason } from "./reshape.js";
import { resultSpec } from "./result-spec.js";
import { isDynamicEach } from "./graph.js";
import { join } from "node:path";

export interface WorkerOptions {
  concurrency?: number;
  /** 외부(msh done 등)에서 로그가 바뀌었는지 확인하는 주기(ms). */
  pollMs?: number;
  /** 매 반복마다 호출 (세션 확인 등). */
  onTick?: () => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 준비된 노드를 레이어 대기 없이 바로 실행한다.
 * run 노드는 직접 실행하고, agent 노드는 캐시에 없으면 ready로 표시해 에이전트에게 넘긴다.
 * 실행 중인 노드도 없고 새로 시작할 노드도 없으면 반환한다 (agent 노드 완료는 msh done이 워커를 다시 깨운다).
 */
export async function runWorker(store: Store, opts: WorkerOptions = {}): Promise<void> {
  const concurrency = opts.concurrency ?? availableParallelism();
  const pollMs = opts.pollMs ?? 200;
  const running = new Map<string, Promise<void>>();
  const onFail = (id: string, node: NodeSpec) => (summary: string) => {
    if (node.fixes !== undefined) return sendBack(store, id, node, summary);
    if (!node.retries) return;
    const failures = consecutiveFailures(store.events(), id, { resetOnPatch: true });
    if (failures > node.retries) return;
    const note = `Attempt ${failures} failed:\n${summary}`;
    // 방금 기록한 실패가 지금도 그 노드의 상태일 때만 다시 대기시킨다 (그 사이 바뀐 노드를 건드리지 않게).
    recordIf(store, (now) => now.nodes.get(id)?.status === "failed", { type: "requeue", ids: [id], notes: node.agent !== undefined ? { [id]: note } : undefined });
  };
  /** 러너별 실행 중인 agent 노드 수. run 노드는 concurrency만 본다. */
  const perRunner = new Map<string, number>();
  /** 실행 중인 헤드리스 agent 노드를 멈추는 함수. */
  const stops = new Map<string, () => void>();

  for (;;) {
    opts.onTick?.();
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return;

    // 실행 중에 rerun(--note 포함)이 들어온 헤드리스 agent 노드는 지금 실행을 멈춘다.
    // 끝까지 돌려도 결과는 버려지고 노트를 붙여 다시 돌기 때문에 비용만 두 번 든다.
    // (msh run의 재평가처럼 rerun이 아닌 stale은 끝까지 돌려 캐시에 남긴다.)
    for (const [id, stop] of stops) {
      const ns = state.nodes.get(id);
      if (ns?.status === "running" && ns.restart) stop();
    }

    // 실행 중 모양 변경: 펼치기, 계획 노드의 수정안. 하나 적용할 때마다 상태를 다시 읽는다.
    // 적용하지 못한 것은 로그에 남겨(reshape-failed, 처음 펼치기는 템플릿 실패) 다음 워커도 다시 시도하지 않는다.
    const reshape = nextReshape(state, state.failedReshapes);
    if (reshape) {
      if ("reason" in reshape) {
        if (reshape.failNode) failNow(store, state.rev, reshape.failNode, reshape.reason);
        else recordIf(store, (now) => now.rev === state.rev, { type: "reshape-failed", key: reshape.key, reason: reshape.reason, rev: state.rev });
      } else {
        try {
          // 이 판에서 계산한 모양 변경이다. 그 사이 그래프가 바뀌었으면 적용하지 않고 새 판으로 다시 계산한다.
          patchGraph(store, reshape.ops, { rev: state.rev });
        } catch (e) {
          if (e instanceof StaleGraph) continue;
          if (reshape.failNode) failNow(store, state.rev, reshape.failNode, `could not expand: ${(e as Error).message}`);
          else recordIf(store, (now) => now.rev === state.rev, { type: "reshape-failed", key: reshape.key, reason: (e as Error).message, rev: state.rev });
        }
      }
      continue;
    }

    let progressed = false;
    for (const id of launchable(state)) {
      if (running.has(id)) continue;
      const node = graph.nodes[id]!;
      if (isDynamicEach(node.each)) continue; // 위의 펼치기가 처리한다
      if (heldForList(state, id)) continue; // 목록을 다시 내는 중: 새 목록으로 펼친 뒤에 돈다
      // 건너뛰기: 기다리던 것이 모두 건너뛰어졌거나, 조건이 거짓.
      const skipWhy = skipReason(state, id);
      if (skipWhy) {
        recordIfCurrent(store, state.rev, id, { type: "finish", id, status: "skipped", summary: `skipped: ${skipWhy}`, rev: state.rev });
        progressed = true;
        continue;
      }
      const runner = resolveNodeRunner(graph, node);
      const { key, material, forced, cacheable, hit, reuseIssue } = cacheLookup(store, state, id, runner);
      const decide = (decision: "ran" | "cached" | "handed-over") => {
        const reasons =
          decision === "cached"
            ? ["its command, inputs and upstream outputs match an earlier successful run"]
            : missReasons({ previous: readKeyRecord(store, id), material, key, forced, cacheable, reuseIssue });
        writeKeyRecord(store, id, { key, material, decision, reasons });
      };
      if (hit) {
        const { outputs: _files, ...entry } = hit;
        const outcome = store.withLock<"cached" | "stale" | "evicted">(() => {
          const now = deriveState(store.events());
          if (now.rev !== state.rev || now.nodes.get(id)?.status !== "pending") return "stale";
          const liveHit = store.cacheGet(key);
          if (!liveHit || (node.outputs && liveHit.outputs !== hit.outputs)) return "evicted";
          store.restoreLog(key, id);
          store.append({ type: "finish", id, status: "cached", key, ...entry, rev: state.rev });
          return "cached";
        });
        if (outcome === "cached") {
          decide("cached");
          progressed = true;
          continue;
        }
        progressed = true;
        if (outcome === "stale") break;
        continue;
      }
      if (node.agent !== undefined && !runner) {
        if (recordIfCurrent(store, state.rev, id, { type: "ready", id, key, rev: state.rev })) {
          decide("handed-over");
        }
        progressed = true;
        continue;
      }
      if (running.size >= concurrency) continue;
      let job: Promise<void>;
      if (runner) {
        const used = perRunner.get(runner.name) ?? 0;
        if (used >= (runner.max ?? DEFAULT_RUNNER_MAX)) continue;
        // 상한에 닿았으면 새 agent 실행을 시작하지 않는다 (한 번만 알리고, 리드가 budget을 올리면 이어 간다).
        if (graph.budget) {
          const spent = budgetUse(store.events());
          const why = overBudget(graph.budget, spent);
          if (why) {
            if (!budgetRecorded(store.events())) recordIf(store, (now) => now.rev === state.rev, { type: "budget", reason: why, limit: graph.budget, spent });
            continue;
          }
        }
        const upstream = upstreamOf(state, id, (dep) => store.outputLog(dep));
        // 격리: 실행 시도마다 자기 worktree에서 실행하고, 성공하면 변경을 본 트리에 반영한다.
        // 경로는 시도 id에서 나오고, 만드는 일은 start가 승인된 뒤에 한다 (거절된 시도가 worktree를 남기지 않게).
        const isolated = (node.team ? isolationOf(graph, node.team) : (graph.org?.isolation ?? "shared")) === "worktree";
        const owner = { run: id, attempt: randomUUID() };
        const wtPath = isolated ? worktreePath(store.root, store.graph, owner) : undefined;
        // 잠금 안에서 시작이 승인됐을 때만 실행한다 (그 사이 그래프가 바뀌었으면 옛 명령을 돌리지 않는다).
        if (!recordIfCurrent(store, state.rev, id, { type: "start", id, key, rev: state.rev })) {
          // 그래프가 바뀌었다: 이 판에서 고른 나머지도 낡았으니 새로 읽고 다시 고른다.
          progressed = true;
          break;
        }
        const promptFile = join(store.runDir(id), "prompt.md");
        writeFileSync(promptFile, buildPrompt({
          id,
          instruction: node.agent!,
          upstream,
          upstreamPath: join(store.runDir(id), "upstream.json"),
          note: state.nodes.get(id)?.note,
          roleNotes: node.role ? { [node.role]: readNotes(store, node.role) } : undefined,
          cwd: resolve(wtPath ?? store.root, node.cwd ?? "."),
          ...(resultSpec(node) ? { result: { describe: resultSpec(node)!, path: resultFile(store, id) } } : {}),
        }));
        perRunner.set(runner.name, used + 1);
        decide("ran");
        let worktree: ExecSpec["worktree"];
        if (wtPath) {
          const share = sharePaths(graph);
          try {
            const path = ensureWorktree(store, owner, share);
            worktree = { path, base: syncWorktree(store, path, share).base, share };
          } catch (e) {
            let left = "";
            try {
              retireWorktree(store, wtPath, share, `run ${id} (attempt ${owner.attempt})`);
            } catch (r) {
              left = `\n${(r as Error).message}`;
            }
            recordIf(store, (now) => now.nodes.get(id)?.status === "running" && now.nodes.get(id)?.key === key, {
              type: "finish", id, status: "failed", key, summary: `could not prepare the worktree: ${(e as Error).message}${left}`,
            });
            perRunner.set(runner.name, used);
            progressed = true;
            continue;
          }
        }
        job = execCommand(store, id, node, key, {
          worktree,
          command: runner.command,
          stdinFile: promptFile,
          env: { MSHR_PROMPT_FILE: promptFile, MSHR_NODE: id, ...runner.modelEnv, ...dataEnv(store, state, id) },
          agent: true,
          onFail: onFail(id, node),
          onStop: (stop) => stops.set(id, stop),
        }).finally(() => {
          stops.delete(id);
          perRunner.set(runner.name, (perRunner.get(runner.name) ?? 1) - 1);
        });
      } else {
        if (!recordIfCurrent(store, state.rev, id, { type: "start", id, key, rev: state.rev })) {
          progressed = true;
          break;
        }
        decide("ran");
        job = execCommand(store, id, node, key, { command: node.run!, env: { MSHR_NODE: id, ...dataEnv(store, state, id) }, agent: false, onFail: onFail(id, node) });
      }
      running.set(id, job.finally(() => running.delete(id)));
      progressed = true;
    }

    if (progressed) continue;
    if (running.size === 0) return;
    await Promise.race([...running.values(), sleep(pollMs)]);
  }
}

/**
 * 워커의 모든 기록은 이 함수로 한다: 잠금 안에서 지금 상태를 다시 읽고, 판단의 전제(cond)가 그대로일 때만 기록한다.
 * 워커는 잠금 밖에서 읽은 상태로 무엇을 할지 고르므로, 그 판단을 기록하기 전에 여기서 다시 확인한다. 기록했으면 true.
 */
function recordIf(store: Store, cond: (now: GraphState) => boolean, ...events: Event[]): boolean {
  return store.withLock(() => {
    if (!cond(deriveState(store.events()))) return false;
    for (const e of events) store.append(e);
    return true;
  });
}

/**
 * 워커가 읽은 그래프 판(rev)이 그대로이고 노드가 아직 pending일 때만 이벤트를 기록한다. 기록했으면 true.
 * 시작(start)은 이 승인이 난 뒤에만 프로세스를 띄운다: 고른 직후 그래프가 바뀌면 지워졌거나 바뀐 명령을 실행하지 않는다.
 */
function recordIfCurrent(store: Store, rev: number, id: string, event: Event): boolean {
  return recordIf(store, (now) => now.rev === rev && now.nodes.get(id)?.status === "pending", event);
}

/** 실행이 끝난 worktree를 치운다. 남은 작업을 보존하지 못해 남겨 뒀으면 그 안내를 돌려준다 (결과 요약에 붙인다). */
function retire(store: Store, id: string, w: { path: string; share: string[] }): string {
  try {
    retireWorktree(store, w.path, w.share, `run ${id} (attempt ${basename(w.path)})`);
    return "";
  } catch (e) {
    return `\n${(e as Error).message}`;
  }
}

/** 시작도 안 한 노드를 바로 실패로 (펼치기 실패 등). 그 판단을 한 판이 그대로일 때만. */
function failNow(store: Store, rev: number, id: string, reason: string): void {
  recordIf(store, (now) => now.rev === rev && now.nodes.get(id)?.status === "pending", { type: "start", id, key: "" }, { type: "finish", id, status: "failed", summary: reason });
}

/**
 * 노드가 결과(JSON)를 쓰는 파일. 실행마다 지우고 시작한다.
 * claim을 주면 그 배정의 파일 (클라이언트 서브에이전트): 배정이 넘어간 뒤 이전 담당자가 늦게 써도 새 담당자의 결과를 덮지 않는다.
 */
export function resultFile(store: Store, id: string, claim?: string): string {
  return join(store.runDir(id), claim ? `result-${claim.slice(0, 12)}.json` : "result.json");
}

/** $MSHR_RESULT (이 노드가 쓸 결과 파일)와 $MSHR_UPSTREAM (직접 의존 노드의 상태·요약·결과 JSON 파일). */
function dataEnv(store: Store, state: GraphState, id: string): Record<string, string> {
  const result = resultFile(store, id);
  rmSync(result, { force: true });
  const upstream = join(store.runDir(id), "upstream.json");
  writeUpstream(upstream, upstreamOf(state, id));
  return { MSHR_RESULT: result, MSHR_UPSTREAM: upstream };
}

/** Direct dependency results, keyed by node ID, as exposed in MSHR_UPSTREAM. */
export function writeUpstream(path: string, upstream: Upstream[]): void {
  writeFileSync(path, JSON.stringify(Object.fromEntries(upstream.map(({ id, ...result }) => [id, result])), null, 2));
}

/** 결과 파일을 읽는다. 없으면 undefined, JSON이 아니면 오류 문자열. */
export function readResult(path: string): { result?: unknown; error?: string } {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  try {
    return { result: JSON.parse(text) };
  } catch (e) {
    return { error: `result file is not valid JSON (${(e as Error).message}): ${text.slice(0, 200)}` };
  }
}

export const DEFAULT_FIX_ROUNDS = 2;

/**
 * fixes가 있는 노드가 실패함: 위쪽 노드를 실패 요약을 노트로 붙여 다시 돌린다 (이 노드와 사이 노드도 다시 평가된다).
 * 횟수는 마지막 plan 이후 이 노드의 실패 수로 센다. 다 쓰면 그대로 실패로 두고 리드가 판단한다.
 */
const SAME_FAILURE = "failed exactly as on the previous try, so it was not sent back again; the check itself may be wrong (see its log)";

/** 지난 계획 이후 이 노드의 바로 전 실패와 요약이 같은가. */
function failedSameWay(store: Store, id: string, summary: string): boolean {
  const events = store.events();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "plan") return false;
    if (e.type === "finish" && e.id === id) return e.status === "failed" && e.summary.replace(`${SAME_FAILURE}\n`, "") === summary;
  }
  return false;
}

/** 재시도는 노드를 초기화하면 다시 세고, 자동 수정 회차는 그 수정이 만든 초기화도 이어서 센다. */
export function consecutiveFailures(events: TimedEvent[], id: string, opts: { resetOnPatch: boolean }): number {
  const from = currentPlan(events)?.index ?? 0;
  let failures = 0;
  deriveState(
    events,
    (e, changes) => {
      if (e.type === "plan") {
        failures = 0;
        return;
      }
      if (e.type === "patch" && !(id in e.graph.nodes)) {
        failures = 0;
        return;
      }
      if (opts.resetOnPatch && (e.type === "reset" || (e.type === "patch" && e.reset.includes(id)))) {
        failures = 0;
        return;
      }
      if (e.type !== "finish" || e.id !== id) return;
      const change = changes.find((c) => c.id === id);
      if (!change) return;
      if (change.to === "failed") failures++;
      else if (change.to === "succeeded" || change.to === "cached" || change.to === "skipped") failures = 0;
    },
    from,
  );
  return failures;
}

function sendBack(store: Store, id: string, node: NodeSpec, summary: string): void {
  const failures = consecutiveFailures(store.events(), id, { resetOnPatch: false });
  const rounds = node.retries ?? DEFAULT_FIX_ROUNDS;
  if (failures > rounds) return;
  const targets = Array.isArray(node.fixes) ? node.fixes : [node.fixes!];
  const note = `${id} failed after your change (automatic send-back ${failures}/${rounds}). Fix it:\n${summary}`;
  try {
    patchGraph(store, targets.map((t) => ({ op: "rerun" as const, id: t, note })));
  } catch {
    // 그래프가 그 사이 바뀌어 대상이 없으면 그냥 실패로 둔다.
  }
}

function killTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch {
    // 이미 종료됨
  }
}

const SUMMARY_LINES = 5;
// CSI(색·커서), OSC(제목·링크, BEL이나 ST로 끝남), 그 밖의 ESC 시퀀스(문자 집합 지정 ESC ( B, 키패드 ESC = 등)
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g;
const MAX_ERROR_LINES = 8;
const ERROR_LINE = /\b(error|errors|fail|failed|failure|failing|not ok|assert\w*|expected|actual|exception|panic|fatal|cannot|unable|undefined|traceback|denied)\b|not found|no such file|✗|×|✖/i;
/** 테스트 러너가 마지막에 찍는 시간·집계 줄. 요약에 넣어도 정보가 없다. */
const NOISE_LINE = /^[#ℹ▶✔]?\s*(duration_ms|duration|time|start at|todo|skipped|cancelled)\b/i;

/**
 * 성공이면 마지막 몇 줄. 실패면 오류처럼 보이는 줄을 먼저 골라 주고 마지막 몇 줄을 붙인다.
 * 마지막 줄만으로는 실패 원인이 안 보이는 경우가 많다 (테스트 러너는 끝에 시간을 찍는다).
 */
function createSummaryAccumulator(exitCode: number, report?: string) {
  let pattern: RegExp | undefined;
  if (report) {
    try {
      pattern = new RegExp(report, "i");
    } catch {
      // An invalid report pattern uses the default summary.
    }
  }
  const picked: string[] = [];
  const useful: string[] = [];
  const errors = new Set<string>();
  const recent = (lines: string[], line: string, limit: number) => {
    lines.push(line);
    if (lines.length > limit) lines.shift();
  };
  return {
    line(raw: string) {
      const visible = raw.slice(-MAX_LINE_LENGTH).replace(ANSI, "").replace(/\r+$/, "");
      const line = visible.slice(visible.lastIndexOf("\r") + 1).trimEnd();
      const trimmed = line.trimStart();
      if (!trimmed) return;
      if (pattern?.test(line)) recent(picked, line, SUMMARY_LINES);
      if (NOISE_LINE.test(trimmed)) return;
      recent(useful, line, exitCode === 0 ? SUMMARY_LINES : 3);
      if (exitCode !== 0 && errors.size < MAX_ERROR_LINES && ERROR_LINE.test(line)) errors.add(trimmed);
    },
    result() {
      const header = `exit ${exitCode}`;
      if (picked.length) return limitSummary([header, ...picked].join("\n"));
      const tail = useful.filter((line) => !errors.has(line.trim()));
      return limitSummary([header, ...errors, ...(errors.size && tail.length ? ["..."] : []), ...tail].join("\n"));
    },
  };
}

const MAX_LINE_LENGTH = 1024 * 1024;

export function summarize(exitCode: number, log: string, report?: string): string {
  const summary = createSummaryAccumulator(exitCode, report);
  for (const line of log.split("\n")) summary.line(line);
  return summary.result();
}

export function summarizeFile(path: string, exitCode: number, report?: string): string {
  const summary = createSummaryAccumulator(exitCode, report);
  const decoder = new StringDecoder("utf8");
  let carry = "";
  for (const chunk of fileChunks(path)) {
    const lines = decoder.write(chunk).split("\n");
    if (lines.length === 1) {
      carry = (carry + lines[0]!).slice(-MAX_LINE_LENGTH);
      continue;
    }
    summary.line(carry + lines[0]!);
    for (let i = 1; i < lines.length - 1; i++) summary.line(lines[i]!);
    carry = lines.at(-1)!;
  }
  summary.line(carry + decoder.end());
  return summary.result();
}

export function readTailForAgent(path: string, maxBytes = 4 * 1024 * 1024): string {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.allocUnsafe(size - start);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, start + length);
      if (!n) break;
      length += n;
    }
    let first = 0;
    if (start > 0) {
      const nl = buffer.indexOf(0x0a, 0);
      if (nl !== -1 && nl + 1 < length) first = nl + 1;
      else while (first < length && (buffer[first]! & 0xc0) === 0x80) first++;
    }
    return buffer.toString("utf8", first, length);
  } finally {
    closeSync(fd);
  }
}

const cost = (c: number | undefined) => (c === undefined ? {} : { costUsd: c });

interface ExecSpec {
  /** 실패로 끝났을 때 (자동 재시도 판단). */
  onFail?: (summary: string) => void;
  command: string;
  env: Record<string, string>;
  /** 이 파일을 stdin으로 넘긴다. */
  stdinFile?: string;
  /** 헤드리스 에이전트 실행: 요약과 실패 판정이 다르다. */
  agent: boolean;
  /** 이 worktree에서 실행하고, 성공하면 base 이후 변경을 본 트리에 반영한다. */
  worktree?: { path: string; base: string; share: string[] };
  /** 실행을 멈추는 함수를 받는다. 멈춘 실행은 변경을 반영하지 않고, 캐시하지 않고, 재시도하지 않는다. */
  onStop?: (stop: () => void) => void;
}

function execCommand(store: Store, id: string, node: NodeSpec, key: string, exec: ExecSpec): Promise<void> {
  const logPath = store.logPath(id);
  return new Promise((done) => {
    let child: ReturnType<typeof spawn>;
    try {
      let stdinFd: number | undefined;
      try {
        stdinFd = exec.stdinFile ? openSync(exec.stdinFile, "r") : undefined;
        child = spawn(exec.command, {
          shell: true,
          cwd: resolve(exec.worktree?.path ?? store.root, node.cwd ?? "."),
          env: { ...process.env, ...node.env, ...exec.env },
          stdio: [stdinFd ?? "ignore", "pipe", "pipe"],
          // 자체 프로세스 그룹으로 띄워서 타임아웃 때 셸의 자식까지 함께 종료한다.
          detached: process.platform !== "win32",
        });
      } finally {
        if (stdinFd !== undefined) closeSync(stdinFd);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.withLock(() => {
        const now = deriveState(store.events());
        const ns = now.nodes.get(id);
        if (ns?.status !== "running" || ns.key !== key) return;
        const left = exec.worktree ? retire(store, id, exec.worktree) : "";
        const summary = `spawn error: ${msg}${left}`;
        store.append({ type: "finish", id, status: "failed", key, exitCode: 127, summary });
        if (!ns.stale) exec.onFail?.(summary);
      });
      done();
      return;
    }
    const log = createWriteStream(logPath);
    child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });

    let timedOut = false;
    let stopped = false;
    let settled = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      if (settled || escalation || child.pid === undefined) return;
      killTree(child.pid, "SIGTERM");
      escalation = setTimeout(() => killTree(child.pid, "SIGKILL"), 500);
    };
    exec.onStop?.(() => {
      if (stopped || settled) return;
      stopped = true;
      terminate();
    });
    const timer = node.timeout
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, node.timeout * 1000)
      : undefined;

    const finish = (exitCode: number, note?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      log.end(() => {
        let outputHash = node.fingerprint === "exit" ? sha256(`${exitCode}`) : sha256File(logPath, `${exitCode}\n`);
        let summary: string;
        let ok = exitCode === 0;
        let costUsd: number | undefined;
        if (exec.agent) {
          const a = agentSummary(readTailForAgent(logPath));
          summary = exitCode === 0 ? a.summary : summarizeFile(logPath, exitCode);
          ok = ok && !a.failed;
          costUsd = a.costUsd;
        } else {
          summary = summarizeFile(logPath, exitCode, node.report);
        }
        if (note) summary = `${note}\n${summary}`;
        const read = readResult(resultFile(store, id));
        let result = read.result;
        if (ok && read.error) {
          ok = false;
          summary = `${read.error}\n${summary}`;
        } else if (ok && resultSpec(node) && result === undefined) {
          ok = false;
          summary = `this node must write its result as JSON to $MSHR_RESULT (${node.planner ? "planner ops" : node.result}), and did not\n${summary}`;
        }
        if (!ok) result = undefined;
        // 결과를 기록하는 일(본 트리 반영, 캐시, finish)은 잠금 하나 안에서, 이 실행이 지금도 그 노드의 실행일 때만 한다.
        // 실행 중에 노드가 바뀌었으면 결과를 버린다. 다시 평가로 넘어간(stale) 실행은 캐시에 남기되,
        // worktree 실행이면 본 트리에 반영하지 않고 버린다 (반영 없이 캐시만 남으면 다음 평가가 변경 없이 넘어간다).
        store.withLock(() => {
          const now = deriveState(store.events());
          const ns = now.nodes.get(id);
          const current = ns?.status === "running" && ns.key === key;
          if (stopped || !current || (ns.stale && exec.worktree)) {
            // 결과를 쓰지 않는다. finish는 stale 노드를 다시 대기시키고 시도·비용만 센다.
            const left = exec.worktree ? retire(store, id, exec.worktree) : "";
            const why = stopped ? "stopped: rerun requested while running" : "discarded: the node changed while running";
            store.append({ type: "finish", id, status: "failed", key, exitCode, summary: `${why}${left}\n${summary}`, ...cost(costUsd) });
            return;
          }
          if (ok && node.planner && result !== undefined) {
            const p = now.graph ? planOps(now.graph, id, result) : { error: "no graph" };
            if (p.error) {
              ok = false;
              result = undefined;
              summary = `${p.error}\n${summary}`;
            }
          }
          if (exec.worktree) {
            const w = exec.worktree;
            if (ok) {
              let applied: ReturnType<typeof applyWorktree> | undefined;
              try {
                applied = applyWorktree(store, w.path, w.base, `${id}: ${summary.split("\n")[0]}`, w.share);
              } catch (error) {
                ok = false;
                result = undefined;
                summary = `could not finish applying the changes to the main tree: ${error instanceof Error ? error.message : String(error)}\n${summary}`;
              }
              if (applied?.ok) {
                if (applied.warning) summary += `\n${applied.warning}`;
                const t = detectTouched(store, now, id, ns.startedAt ?? new Date().toISOString(), applied.files);
                if (t && t.outside.length > 0) store.append({ type: "touched", ...t });
              } else if (applied) {
                ok = false;
                result = undefined;
                summary =
                  `could not apply the changes to the main tree (${applied.files.join(", ")}): ${applied.error}\n` +
                  `kept as commit ${applied.commit.slice(0, 10)} (${keptRef(store.root, w.path, applied.commit)}); rerun the node to redo it on the current tree.\n${summary}`;
              }
            }
            // 반영하지 못한 커밋과 남은 수정은 preserveWork가 refs/mshr/kept/<시도 id>/에 남긴다.
            summary += retire(store, id, w);
          }
          // 선언한 산출물: 없으면 실패, 있으면 그 내용이 출력 해시에 들어간다 (로그가 같아도 산출물이 바뀌면 아래 노드가 안다).
          let files: string | undefined;
          if (ok && node.outputs) {
            const h = hashOutputs(store.root, node.outputs);
            if (h === null) {
              ok = false;
              summary = `declared outputs were not produced: no file matches ${node.outputs.join(", ")}\n${summary}`;
            } else {
              files = h;
              outputHash = sha256(`${outputHash}\noutputs ${h}`);
            }
          }
          summary = limitSummary(summary);
          if (ok) {
            // 같은 로그라도 report가 선택한 요약이 바뀌면 하위가 읽는 값이 달라진다.
            if (node.report && node.fingerprint !== "exit") outputHash = sha256(JSON.stringify([outputHash, summary]));
            // 결과가 아래 노드의 입력이므로 출력 해시에 넣는다 (결과가 같으면 아래 노드는 캐시로 넘어간다).
            if (result !== undefined) outputHash = sha256(`${outputHash}\n${JSON.stringify(result)}`);
            const withResult = result !== undefined ? { result } : {};
            store.cachePut(key, { outputHash, summary, exitCode, ...withResult, ...(files ? { outputs: files } : {}) }, logPath);
            store.append({ type: "finish", id, status: "succeeded", key, outputHash, exitCode, summary, ...cost(costUsd), ...withResult });
          } else {
            // 고친 뒤에도 검사가 똑같이 실패하면 더 돌려보내지 않는다: 고칠 대상이 아니라 검사 자체가 문제일 때가 많다.
            const same = node.fixes !== undefined && failedSameWay(store, id, summary);
            if (same) summary = `${SAME_FAILURE}\n${summary}`;
            store.append({ type: "finish", id, status: "failed", key, outputHash, exitCode, summary, ...cost(costUsd) });
            if (!same && !ns.stale) exec.onFail?.(summary);
          }
        });
        done();
      });
    };

    child.on("error", (err) => finish(127, `spawn error: ${err.message}`));
    child.on("close", (code, signal) => {
      if (stopped) finish(130, "stopped for a rerun");
      else if (timedOut) finish(124, `timed out after ${node.timeout}s`);
      else finish(code ?? (signal ? 128 : 1), signal ? `killed by ${signal}` : undefined);
    });
  });
}
