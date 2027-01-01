import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { askOrReuse } from "./approval.js";
import { lapsedApprovals } from "./approval-files.js";
import { budgetUse, overBudget } from "./budget.js";
import { cacheLookup, outputsLeft, reviewKeyMatches } from "./cache-reuse.js";
import { talkCommands } from "./commands.js";
import type { Event, TimedEvent } from "./events.js";
import { dataEnv, execCommand, resultFile, type ExecSpec } from "./exec.js";
import { APPROVAL_KEPT, editsToTell, keptEdits, missReasons } from "./explain.js";
import { descendants, isDynamicEach, nodeKind } from "./graph.js";
import { handEdits, withEdits } from "./hand-edits.js";
import { readKeyRecord, writeKeyRecord } from "./key-record.js";
import { noteBefore } from "./later-edits.js";
import { readNotes } from "./notes.js";
import { filesToReview } from "./outdated.js";
import { patchGraph, StaleGraph } from "./patch.js";
import { currentPlan } from "./plan.js";
import { budgetRecorded, heldForList, nextReshape, skipReason } from "./reshape.js";
import { resultSpec } from "./result-spec.js";
import { buildPrompt, DEFAULT_RUNNER_MAX, HOST, launchOf, resolveNodeRunner, webEnv } from "./runners.js";
import { upper } from "./upper.js";
import { handedSkillsDir, handOutSkills, type TaskSkill } from "./skills.js";
import { deriveState, launchable, upstreamOf, type GraphState } from "./state.js";
import { isCurrentRun } from "./node-state.js";
import type { Store } from "./store.js";
import { briefing } from "./talk.js";
import type { NodeSpec } from "./types.js";
import { ensureWorktree, isolationOf, retireWorktree, sharePaths, syncWorktree, worktreePath } from "./worktree.js";

export { readTailForAgent, summarize, summarizeFile } from "./summarize.js";

export interface WorkerOptions {
  concurrency?: number;
  /** 외부(msh done 등)에서 로그가 바뀌었는지 확인하는 주기(ms). */
  pollMs?: number;
  /** 매 반복마다 호출 (세션 확인 등). */
  onTick?: () => void;
  /** 헤드리스 agent에게 더 줄 환경 변수 (이 msh를 가리키는 PATH). */
  agentEnv?: Record<string, string>;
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
  const onFail = (id: string, node: NodeSpec, isolated = false) => (summary: string, unfitResult: boolean) => {
    if (unfitResult && node.agent !== undefined) return askAgain(store, id, node, summary, isolated);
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
  /** 이 워커가 돌리는 실행과 그것을 멈추는 함수. */
  const stops = new Map<string, { key: string; agent: boolean; stop: (why: string) => void }>();

  for (;;) {
    opts.onTick?.();
    const state = deriveState(store.events());
    const graph = state.graph;
    if (!graph) return;

    // 더는 그 노드의 실행이 아니면(msh stop, 삭제) 멈춘다.
    // 실행 중에 rerun(--note 포함)이 들어온 헤드리스 agent 노드는 지금 실행을 멈춘다.
    // 끝까지 돌려도 결과는 버려지고 노트를 붙여 다시 돌기 때문에 비용만 두 번 든다.
    // (msh run의 재평가처럼 rerun이 아닌 stale은 끝까지 돌려 캐시에 남긴다.)
    for (const [id, { key, agent, stop }] of stops) {
      if (!isCurrentRun(state, id, key)) stop("the node was stopped or removed while running");
      else if (agent && state.nodes.get(id)!.restart) stop("rerun requested while running");
    }
    if (state.stopped) {
      if (running.size === 0) return;
      await Promise.race([...running.values(), sleep(pollMs)]);
      continue;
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
      if (nodeKind(node) === "approval") {
        const step = askOrReuse(store, state, id);
        if (step.kind === "wait") continue;
        if (step.kind === "recheck") {
          recordIfCurrent(store, state.rev, id, step.event);
          progressed = true;
          break;
        }
        const { event, key, material, reused, keep } = step;
        if (recordIfCurrent(store, state.rev, id, event)) {
          keep();
          writeKeyRecord(store, id, { key, material, decision: reused ? "cached" : "asked", reasons: reused ? [APPROVAL_KEPT] : [] });
        }
        progressed = true;
        continue;
      }
      const runner = resolveNodeRunner(graph, node);
      const { key, material, forced, cacheable, approved, hit, edits, reuseIssue, aged } = cacheLookup(store, state, id, runner);
      // 시작을 기록하면 지난번에 끝낸 뒤의 수정인지 더는 알 수 없으므로 여기서 본다.
      const edited = hit ? [] : editsToTell(store, graph, id);
      const reviewed = node.reviewOf === undefined ? undefined : filesToReview(store.root, state, id);
      const decide = (decision: "ran" | "cached" | "handed-over") => {
        const reasons =
          decision === "cached"
            ? [
                approved ? "it already succeeded under the current approval" : node.reviewOf ? "the Git review target and node inputs match an earlier successful review" : "its command, inputs and upstream outputs match an earlier successful run",
                ...(aged ? [`${aged}, but the run that uses it has not finished yet`] : []),
                ...(edits ? [keptEdits(id, node, edits.files)] : []),
              ]
            : missReasons({ previous: readKeyRecord(store, id), material, key, forced, cacheable, reuseIssue });
        writeKeyRecord(store, id, { key, material, decision, reasons, ...(edited.length ? { edited } : {}), ...(reviewed ? { reviewed } : {}) });
      };
      if (hit) {
        const outcome = store.withLock<"cached" | "stale" | "evicted">(() => {
          const now = deriveState(store.events());
          if (now.rev !== state.rev || now.nodes.get(id)?.status !== "pending") return "stale";
          // A managed worktree may have been applied between lookup and taking the graph lock.
          if (!reviewKeyMatches(store, now, id, key)) return "evicted";
          const stored = store.cacheGet(key);
          // 고친 산출물을 받아들일 때는 그 사이 또 고쳤을 수 있으므로 다시 읽는다.
          const liveHit = stored && withEdits(stored, edits && handEdits(store, id, node, key, stored, outputsLeft(store, state, id)));
          if (!liveHit || (node.outputs && liveHit.outputs !== hit.outputs)) return "evicted";
          const { outputs: _outputs, files: _files, made: _made, ...entry } = liveHit;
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
      // 스킬을 건넬 수 없으면(가져온 적이 없거나 내용이 바뀌었으면) 없이 시작하지 않고 실패로 알린다.
      const equip = (): TaskSkill[] | null => {
        try {
          return handOutSkills(store, material.skills ?? []);
        } catch (e) {
          failNow(store, state.rev, id, (e as Error).message);
          return null;
        }
      };
      if (node.agent !== undefined && !runner) {
        if (!equip()) {
          progressed = true;
          continue;
        }
        noteBefore(store, graph, id);
        if (recordIfCurrent(store, state.rev, id, { type: "ready", id, key, rev: state.rev })) {
          decide("handed-over");
        }
        progressed = true;
        continue;
      }
      if (running.size >= concurrency) continue;
      // 승인한 뒤 바뀐 파일로는 시작하지 않는다: 그 승인부터 다시 평가해 새로 묻는다.
      const { lapsed, unsettled } = lapsedApprovals(store, state, id);
      // 함께 도는 작업이 바꾸는 중일 수 있으면 그 작업이 끝난 뒤에 정한다.
      if (unsettled) continue;
      if (lapsed.length > 0) {
        recordIfCurrent(store, state.rev, id, { type: "reset", ids: [...descendants(graph, lapsed)], lapsed });
        progressed = true;
        break;
      }
      let job: Promise<void>;
      if (runner) {
        const used = perRunner.get(runner.name) ?? 0;
        if (used >= (runner.max ?? DEFAULT_RUNNER_MAX)) continue;
        const barred = upper.hostOnly(store);
        if (barred) {
          failNow(store, state.rev, id, `not started: ${barred}. Do this step with your own subagent: msh patch it to runner: ${HOST}`);
          progressed = true;
          continue;
        }
        // 상한에 닿았으면 새 agent 실행을 시작하지 않는다 (한 번만 알리고, 리드가 budget을 올리면 이어 간다).
        if (graph.budget) {
          const spent = budgetUse(store.events());
          const why = overBudget(graph.budget, spent);
          if (why) {
            if (!budgetRecorded(store.events())) recordIf(store, (now) => now.rev === state.rev, { type: "budget", reason: why, limit: graph.budget, spent });
            continue;
          }
        }
        const skills = equip();
        if (!skills) {
          progressed = true;
          continue;
        }
        const upstream = upstreamOf(state, id, (dep) => store.outputLog(dep));
        // 격리: 실행 시도마다 자기 worktree에서 실행하고, 성공하면 변경을 본 트리에 반영한다.
        // 경로는 시도 id에서 나오고, 만드는 일은 start가 승인된 뒤에 한다 (거절된 시도가 worktree를 남기지 않게).
        const isolated = (node.team ? isolationOf(graph, node.team) : (graph.org?.isolation ?? "shared")) === "worktree";
        const owner = { run: id, attempt: randomUUID() };
        const wtPath = isolated ? worktreePath(store.root, store.graph, owner) : undefined;
        // 잠금 안에서 시작이 승인됐을 때만 실행한다 (그 사이 그래프가 바뀌었으면 옛 명령을 돌리지 않는다).
        const token = randomUUID();
        noteBefore(store, graph, id);
        if (!recordIfCurrent(store, state.rev, id, { type: "start", id, key, rev: state.rev, token })) {
          // 그래프가 바뀌었다: 이 판에서 고른 나머지도 낡았으니 새로 읽고 다시 고른다.
          progressed = true;
          break;
        }
        // 시작을 기록하기 직전에 온 말까지 넣는다. 그 뒤에 온 말은 inbox에 있다.
        const messages = briefing(deriveState(store.events()), id);
        // 노드의 env가 다른 그래프를 가리키면 그것을 존중하고, 말하는 명령에만 이 그래프를 박는다.
        const elsewhere = node.env?.MSHR_ROOT !== undefined || node.env?.MSHR_GRAPH !== undefined;
        const promptFile = join(store.runDir(id), "prompt.md");
        const shared = upper.shared(store);
        writeFileSync(promptFile, buildPrompt({
          id,
          instruction: node.agent!,
          upstream,
          upstreamPath: join(store.runDir(id), "upstream.json"),
          note: state.nodes.get(id)?.note,
          edited,
          messages,
          skills,
          shared: shared?.brief,
          talk: { ...talkCommands({ id, claim: token }, elsewhere ? { root: store.root, graph: store.graph } : { inherited: true })!, leadSleeps: false },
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
          ...launchOf(runner, store.isAway, !!shared),
          stdinFile: promptFile,
          env: {
            ...opts.agentEnv, MSHR_ROOT: node.env?.MSHR_ROOT ?? store.root, MSHR_GRAPH: node.env?.MSHR_GRAPH ?? store.graph ?? "main", MSHR_DIR: store.dir,
            MSHR_PROMPT_FILE: promptFile, MSHR_SKILLS_DIR: handedSkillsDir(store), ...(shared ? { MSHR_SHARED_DIR: shared.dir } : {}), MSHR_NODE: id, ...runner.modelEnv, ...webEnv(node), ...dataEnv(store, state, id),
          },
          agent: true,
          onFail: onFail(id, node, isolated),
          onStop: (stop) => stops.set(id, { key, agent: true, stop }),
        }).finally(() => {
          perRunner.set(runner.name, (perRunner.get(runner.name) ?? 1) - 1);
        });
      } else {
        noteBefore(store, graph, id);
        if (!recordIfCurrent(store, state.rev, id, { type: "start", id, key, rev: state.rev })) {
          progressed = true;
          break;
        }
        decide("ran");
        job = execCommand(store, id, node, key, { command: node.run!, env: { MSHR_NODE: id, ...dataEnv(store, state, id) }, agent: false, inputs: material.inputs, onFail: onFail(id, node), onStop: (stop) => stops.set(id, { key, agent: false, stop }) });
      }
      running.set(id, job.finally(() => {
        stops.delete(id);
        running.delete(id);
      }));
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

/** 시작도 안 한 노드를 바로 실패로 (펼치기 실패 등). 그 판단을 한 판이 그대로일 때만. */
function failNow(store: Store, rev: number, id: string, reason: string): void {
  recordIf(store, (now) => now.rev === rev && now.nodes.get(id)?.status === "pending", { type: "start", id, key: "" }, { type: "finish", id, status: "failed", summary: reason });
}

export const DEFAULT_FIX_ROUNDS = 2;

/**
 * 재시도는 노드를 초기화하면 다시 세고, 자동 수정 회차는 그 수정이 만든 초기화도 이어서 센다.
 * unfitResult를 주면 내놓은 결과(JSON)가 까닭인 실패만(true), 또는 그것을 빼고(false) 센다.
 */
export function consecutiveFailures(events: TimedEvent[], id: string, opts: { resetOnPatch: boolean; unfitResult?: boolean }): number {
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
      if (opts.resetOnPatch && ((e.type === "reset" && (!e.ids || e.ids.includes(id))) || (e.type === "patch" && e.reset.includes(id)))) {
        failures = 0;
        return;
      }
      if (e.type !== "finish" || e.id !== id) return;
      const change = changes.find((c) => c.id === id);
      if (!change) return;
      if (change.to === "failed") failures += opts.unfitResult === undefined || opts.unfitResult === !!e.unfitResult ? 1 : 0;
      else if (change.to === "succeeded" || change.to === "cached" || change.to === "skipped") failures = 0;
    },
    from,
  );
  return failures;
}

/**
 * fixes가 있는 노드가 실패함: 위쪽 노드를 실패 요약을 노트로 붙여 다시 돌린다 (이 노드와 사이 노드도 다시 평가된다).
 * 횟수는 마지막 plan 이후 이 노드의 실패 수로 센다. 다 쓰면 그대로 실패로 두고 리드가 판단한다.
 */
function sendBack(store: Store, id: string, node: NodeSpec, summary: string): void {
  const failures = consecutiveFailures(store.events(), id, { resetOnPatch: false, unfitResult: false });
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

/**
 * 헤드리스 에이전트가 일은 마쳤는데 결과(JSON)가 없거나 스키마에 맞지 않았다: 무엇이 틀렸는지 알려 그 노드에게 다시 내게 한다.
 * 앞 노드의 탓이 아니므로 fixes가 있어도 돌려보내지 않는다. retries를 적지 않았으면(또는 돌려보내는 횟수로 쓰였으면) 한 번만 한다.
 */
function askAgain(store: Store, id: string, node: NodeSpec, summary: string, isolated: boolean): void {
  const times = node.fixes === undefined ? (node.retries ?? 1) : 1;
  if (consecutiveFailures(store.events(), id, { resetOnPatch: true, unfitResult: true }) > times) return;
  const work = isolated
    ? "Its file changes were not kept in this directory."
    : "Its file changes are still in place: check them and go on from there instead of starting over.";
  const note = `Your previous attempt finished the work, but its result could not be used. ${work} Write the whole result again, corrected:\n${summary}`;
  recordIf(store, (now) => now.nodes.get(id)?.status === "failed", { type: "requeue", ids: [id], notes: { [id]: note } });
}
