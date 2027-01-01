import { settleApproved } from "./approval-files.js";
import { approvedKey, reviewKeyMatches } from "./cache-reuse.js";
import { listFiles } from "./key-record.js";
import { descendants } from "./graph.js";
import { rewroteField } from "./later-edits.js";
import { watchInputs } from "./input-watch.js";
import { nodeEnv } from "./run-env.js";
import { limitSummary } from "./summary-limit.js";
import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { closeSync, createWriteStream, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { hashInputs, outputsHash, sha256, sha256File, workFingerprint } from "./hash.js";
import { detectTouched } from "./boundary.js";
import { planOps } from "./planner.js";
import { resultProblem, resultSpec } from "./result-spec.js";
import { readAgentResult, splitSteps } from "./agent-output.js";
import { endGroup, startProcess } from "./run-process.js";
import { deriveState, upstreamOf, type GraphState, type Upstream } from "./state.js";
import { isCurrentRun } from "./node-state.js";
import type { Store } from "./store.js";
import { summarizeFile } from "./summarize.js";
import type { NodeSpec } from "./types.js";
import { applyWorktree, keptRef, preserveWork, retireWorktree } from "./worktree.js";

/** 실행이 끝난 worktree를 치운다. 남은 작업을 보존하지 못해 남겨 뒀으면 그 안내를 돌려준다 (결과 요약에 붙인다). */
function retire(store: Store, id: string, w: { path: string; share: string[] }): string {
  try {
    retireWorktree(store, w.path, w.share, `run ${id} (attempt ${basename(w.path)})`);
    return "";
  } catch (e) {
    return `\n${(e as Error).message}`;
  }
}

/**
 * 노드가 결과(JSON)를 쓰는 파일. 실행마다 지우고 시작한다.
 * claim을 주면 그 배정의 파일 (클라이언트 서브에이전트): 배정이 넘어간 뒤 이전 담당자가 늦게 써도 새 담당자의 결과를 덮지 않는다.
 */
export function resultFile(store: Store, id: string, claim?: string): string {
  return join(store.runDir(id), claim ? `result-${claim.slice(0, 12)}.json` : "result.json");
}

/** $MSHR_RESULT (이 노드가 쓸 결과 파일)와 $MSHR_UPSTREAM (직접 의존 노드의 상태·요약·결과 JSON 파일). */
export function dataEnv(store: Store, state: GraphState, id: string): Record<string, string> {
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

/** 받지 못한 결과를 다시 낼 쪽에 보여 줄 길이. */
const WROTE_SHOWN = 1500;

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

const cost = (c: number | undefined) => (c === undefined ? {} : { costUsd: c });

export interface ExecSpec {
  /** 실패로 끝났을 때 (자동 재시도 판단). unfitResult: 까닭이 일이 아니라 내놓은 결과(JSON)다. */
  onFail?: (summary: string, unfitResult: boolean) => void;
  command: string;
  env: Record<string, string>;
  /** 이 파일을 stdin으로 넘긴다. */
  stdinFile?: string;
  /** 헤드리스 에이전트 실행: 요약과 실패 판정이 다르다. */
  agent: boolean;
  /** 표준 출력이 한 일의 기록이다: 결과만 로그에 두고 나머지는 stepsPath에 적는다 (runners.ts의 launchOf). */
  steps?: boolean;
  /** 이 worktree에서 실행하고, 성공하면 base 이후 변경을 본 트리에 반영한다. */
  worktree?: { path: string; base: string; share: string[] };
  /** run 노드: 캐시 키를 만든 입력 파일의 해시. 도는 동안 바뀌었으면 결과를 캐시하지 않는다. */
  inputs?: [string, string][];
  /** 실행을 멈추는 함수를 받는다 (why: 기록에 남길 이유). 멈춘 실행은 변경을 반영하지 않고, 캐시하지 않고, 재시도하지 않는다. */
  onStop?: (stop: (why: string) => void) => void;
}

export function execCommand(store: Store, id: string, node: NodeSpec, key: string, exec: ExecSpec): Promise<void> {
  const logPath = store.logPath(id);
  rmSync(store.stepsPath(id), { force: true });
  const changedInputs = exec.inputs ? watchInputs(store.root, node, exec.inputs) : () => [];
  return new Promise((done) => {
    let child: ChildProcess;
    let forget: () => void;
    try {
      let stdinFd: number | undefined;
      try {
        stdinFd = exec.stdinFile ? openSync(exec.stdinFile, "r") : undefined;
        ({ child, forget } = startProcess(store, id, key, exec.command, {
          cwd: resolve(exec.worktree?.path ?? store.root, node.cwd ?? "."),
          env: { ...nodeEnv(node), ...exec.env },
          stdio: [stdinFd ?? "ignore", "pipe", "pipe"],
        }));
      } finally {
        if (stdinFd !== undefined) closeSync(stdinFd);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.withLock(() => {
        const now = deriveState(store.events());
        if (!isCurrentRun(now, id, key)) return;
        const ns = now.nodes.get(id)!;
        const left = exec.worktree ? retire(store, id, exec.worktree) : "";
        const summary = `spawn error: ${msg}${left}`;
        store.append({ type: "finish", id, status: "failed", key, exitCode: 127, summary });
        if (!ns.stale) exec.onFail?.(summary, false);
      });
      done();
      return;
    }
    const log = createWriteStream(logPath);
    const steps = exec.steps ? splitSteps(child.stdout!, log, store.stepsPath(id)) : undefined;
    if (!steps) child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });

    let timedOut = false;
    let stopped: string | undefined;
    let settled = false;
    let ending: Promise<unknown> | undefined;
    const terminate = () => {
      if (settled || ending || child.pid === undefined) return;
      ending = endGroup(child.pid).then(async () => {
        // 그룹을 벗어난 자식이 출력을 쥐고 있으면 close가 오지 않는다. 잠깐 기다린 뒤 이쪽에서 닫는다.
        if (!settled) await sleep(200);
        child.stdout!.destroy();
        child.stderr!.destroy();
      });
    };
    exec.onStop?.((why) => {
      if (stopped || settled) return;
      stopped = why;
      terminate();
    });
    const timer = node.timeout
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, node.timeout * 1000)
      : undefined;

    const finish = async (exitCode: number, note?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // 끝내는 중이면 셸이 먼저 끝났어도 그룹의 나머지까지 끝난 뒤에 기록한다.
      await ending;
      forget();
      steps?.end();
      log.end(() => {
        let outputHash = node.fingerprint === "exit" ? sha256(`${exitCode}`) : sha256File(logPath, `${exitCode}\n`);
        let summary: string;
        let ok = exitCode === 0;
        let costUsd: number | undefined;
        if (exec.agent) {
          const a = readAgentResult(logPath, exitCode);
          summary = a.summary;
          ok = !a.failed;
          costUsd = a.costUsd;
        } else {
          summary = summarizeFile(logPath, exitCode, node.report);
        }
        /** 작업을 돌려놓은 실행이 남긴 말. 아래의 결과 검사는 붙이지 않는다. */
        const report = summary;
        if (note) summary = `${note}\n${summary}`;
        const read = readResult(resultFile(store, id));
        let result = read.result;
        let unfitResult = false;
        const refuse = (why: string) => {
          ok = false;
          unfitResult = true;
          summary = `${why}\n${summary}`;
        };
        const unfit = ok && !read.error ? resultProblem(node, result) : undefined;
        if (ok && read.error) refuse(read.error);
        else if (unfit && result === undefined) refuse(`this node must write its result as JSON to $MSHR_RESULT (${node.result ? resultSpec(node) : "planner ops"}), and did not`);
        else if (unfit) refuse(`${unfit}\nIt must be: ${resultSpec(node)}\nIt wrote: ${limitSummary(JSON.stringify(result), WROTE_SHOWN)}`);
        if (!ok) result = undefined;
        // 결과를 기록하는 일(본 트리 반영, 캐시, finish)은 잠금 하나 안에서, 이 실행이 지금도 그 노드의 실행일 때만 한다.
        // 실행 중에 노드가 바뀌었으면 결과를 버린다. 다시 평가로 넘어간(stale) 실행은 캐시에 남기되,
        // worktree 실행이면 본 트리에 반영하지 않고 버린다 (반영 없이 캐시만 남으면 다음 평가가 변경 없이 넘어간다).
        /** 본 트리에 반영한 파일. 본 트리에서 바로 일했으면 undefined. */
        let applies: string[] | undefined = exec.worktree ? [] : undefined;
        /** 산출물을 파일마다 적어 둘까. 명령의 것은 뒤에 고칠 에이전트가 있을 때만 쓰인다. */
        const listsFiles = (now: GraphState) => exec.agent || [...descendants(now.graph!, [id])].some((x) => now.graph!.nodes[x]?.agent !== undefined);
        const record = (now: GraphState) => {
          const ns = now.nodes.get(id);
          if (!stopped && isCurrentRun(now, id, key) && ns!.handedBack) {
            // 답을 기다리려고 돌려놓았다: 성공도 실패도 아니고 캐시하지 않는다. 답이 오면 이 말을 받아 새로 시작한다.
            let kept: string | undefined;
            try {
              kept = exec.worktree && preserveWork(store, exec.worktree.path, exec.worktree.share);
            } catch {
              // 남기지 못했으면 아래 retire가 worktree를 지우지 않고 경로와 이유를 알린다.
            }
            const files = kept ? `\nIts file changes are not in the tree. They are kept as commit ${kept.slice(0, 10)}.` : "";
            const left = exec.worktree ? retire(store, id, exec.worktree) : "";
            const text = `The previous attempt put this step back to wait for an answer (see the messages about this step).${files}${left}\nWhat it reported:\n${report}`;
            store.append({ type: "finish", id, status: "failed", handedBack: true, key, exitCode, summary: limitSummary(text), ...cost(costUsd), ...rewroteField(store, id, applies) });
            return;
          }
          if (stopped || !isCurrentRun(now, id, key) || (ns!.stale && exec.worktree)) {
            // 결과를 쓰지 않는다. finish는 stale 노드를 다시 대기시키고 시도·비용만 센다.
            const left = exec.worktree ? retire(store, id, exec.worktree) : "";
            const why = stopped ? `stopped: ${stopped}` : "discarded: the node changed while running";
            store.append({ type: "finish", id, status: "failed", key, exitCode, summary: `${why}${left}\n${summary}`, ...cost(costUsd), ...rewroteField(store, id, applies) });
            return;
          }
          if (ok && node.planner && result !== undefined) {
            const p = now.graph ? planOps(now.graph, id, result) : { error: "no graph" };
            if (p.error) {
              refuse(p.error);
              result = undefined;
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
                applies = applied.files;
                if (applied.warning) summary += `\n${applied.warning}`;
                const t = detectTouched(store, now, id, ns!.startedAt ?? new Date().toISOString(), applied.files);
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
          let outputs: string | undefined;
          let made: [string, string][] | undefined;
          if (ok && node.outputs) {
            made = hashInputs(store.root, node.outputs);
            const h = outputsHash(made);
            if (h === null) {
              ok = false;
              summary = `declared outputs were not produced: no file matches ${node.outputs.join(", ")}\n${summary}`;
            } else {
              outputs = h;
              outputHash = sha256(`${outputHash}\noutputs ${h}`);
            }
          }
          summary = limitSummary(summary);
          if (ok) {
            const work = exec.agent ? workFingerprint(store.root, node, id) : null;
            if (work) outputHash = sha256(`${outputHash}\nwork ${work}`);
            // 같은 로그라도 report가 선택한 요약이 바뀌면 하위가 읽는 값이 달라진다.
            if (node.report && node.fingerprint !== "exit") outputHash = sha256(JSON.stringify([outputHash, summary]));
            // 결과가 아래 노드의 입력이므로 출력 해시에 넣는다 (결과가 같으면 아래 노드는 캐시로 넘어간다).
            if (result !== undefined) outputHash = sha256(`${outputHash}\n${JSON.stringify(result)}`);
            const withResult = result !== undefined ? { result } : {};
            const moved = changedInputs();
            const entry = { outputHash, summary, exitCode, ...withResult, ...(outputs ? { outputs } : {}), ...(outputs && listsFiles(now) ? { files: made } : {}) };
            // 승인받은 명령이 자기 입력을 바꿨으면(버전 올리기) 승인 한 번은 성공 한 번까지라 바꾼 뒤의 내용으로도 적어 두고 되풀이하지 않는다.
            const again = approvedKey(store, now, id);
            if (again && (moved.length > 0 || again !== key)) store.cachePut(again, entry, logPath);
            if (moved.length > 0 && !again) {
              // 출력 해시에는 넣지 않는다: 하위 노드가 읽는 출력은 그대로다.
              summary = limitSummary(`inputs changed while it ran (${listFiles(moved)}), so this result is not cached; the next run checks again\n${summary}`);
            } else if (moved.length === 0 && reviewKeyMatches(store, now, id, key, !!exec.worktree)) {
              store.cachePut(key, entry, logPath);
            }
            store.append({ type: "finish", id, status: "succeeded", key, outputHash, exitCode, summary, ...cost(costUsd), ...withResult, ...rewroteField(store, id, applies) });
          } else {
            // 고친 뒤에도 검사가 똑같이 실패하면 더 돌려보내지 않는다: 고칠 대상이 아니라 검사 자체가 문제일 때가 많다.
            const same = node.fixes !== undefined && !unfitResult && failedSameWay(store, id, summary);
            if (same) summary = `${SAME_FAILURE}\n${summary}`;
            store.append({ type: "finish", id, status: "failed", key, outputHash, exitCode, summary, ...(unfitResult ? { unfitResult } : {}), ...cost(costUsd), ...rewroteField(store, id, applies) });
            if (!same && !ns!.stale) exec.onFail?.(summary, unfitResult);
          }
        };
        store.withLock(() => {
          const now = deriveState(store.events());
          record(now);
          // 실패하거나 멈춘 명령도 파일을 바꿨을 수 있다. worktree의 변경은 기록하면서 본 트리에 들어온다.
          if (now.graph?.nodes[id]) settleApproved(store, now, id, applies);
        });
        done();
      });
    };

    child.on("error", (err) => finish(127, `spawn error: ${err.message}`));
    child.on("close", (code, signal) => {
      if (stopped) finish(130, `stopped: ${stopped}`);
      else if (timedOut) finish(124, `timed out after ${node.timeout}s`);
      else finish(code ?? (signal ? 128 : 1), signal ? `killed by ${signal}` : undefined);
    });
  });
}
