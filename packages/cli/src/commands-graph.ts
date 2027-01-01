import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  deriveState,
  pendingApprovals,
  pollWait,
  runOutcome,
  readCursor,
  applyEdits,
  previewEdits,
  projectRoot,
  updateBudget,
  PatchError,
  nodeKind,
  Store,
  beginRun,
  validPlanId,
  workerMain,
  stopRun,
  describeSignal,
  mshCommand,
  graphName,
  explainNode,
  renderExplanation,
  budgetUse,
  describeBudget,
  overBudget,
  buildMapData,
  hasCurrentLog,
  publicNodeState,
  editTeam,
  keptRefPrefix,
  keptWorktrees,
  retryKeptWorktrees,
  gcStore,
  type GcResult,
  sharePaths,
  shellQuote,
  stopReleasedWork,
} from "@mshr/core";
import { renderMapHtml } from "@mshr/ui";
import { stringify as stringifyYaml } from "yaml";
import { editOps } from "./edits.js";
import { needId, UsageError } from "./input.js";
import { planCommand } from "./plan.js";
import { oneLine, renderApproval, renderLeadMessage, renderMermaid, renderStatus, statusJson, renderUserReply } from "./render.js";
import { VERSION } from "./help.js";
import { embedImages } from "./map-image.js";
import { createReplier } from "./map-reply.js";
import { serveMap } from "./serve.js";
import { memberAdapters, mshOnPath, throttledReconcile } from "./members.js";
import { setTimeout as sleep } from "node:timers/promises";
import type { CommandHandler } from "./index.js";
import { tellReleased } from "./commands-agent.js";

function patchFailure(err: unknown, json: boolean) {
  if (!(err instanceof PatchError)) throw err;
  if (json) console.log(JSON.stringify({ ok: false, errors: err.errors }));
  else for (const e of err.errors) console.error(`error${e.node ? ` [${e.node}]` : ""}: ${e.message}`);
  return 1;
}

const previewCommand: CommandHandler = ({ command, rest, values, json, out, requireStore }) => {
  if (command === "impact" && (!values.rerun || rest.length))
    throw new UsageError(`usage: ${mshCommand("impact")} --rerun <node>`);
  // A first patch may build a graph from scratch. Its preview must not create .mshr.
  const store = command === "impact" || projectRoot(process.cwd()) !== null ? requireStore() : Store.find(process.cwd());
  const ops = command === "impact"
    ? editOps("rerun", [values.rerun!], values)
    : editOps("patch", rest, values);
  try {
    const impact = previewEdits(store?.events() ?? [], ops, store ?? { root: process.cwd(), graph: graphName() });
    const sections = [
      ["affected", impact.affected], ["re-evaluate", impact.reset], ["force rerun", impact.force],
      ["removed", impact.removed], ["release claims", impact.released], ["unchanged", impact.unchanged],
    ] as const;
    out(sections.map(([label, ids]) => `${label}: ${ids.join(", ") || "(none)"}`).join("\n"), { ok: true, ...impact });
    return 0;
  } catch (err) {
    return patchFailure(err, json);
  }
};

const editCommand: CommandHandler = async ({ command, rest, values, json, out, openForEdit, startWorker }) => {
  // 인자와 파일을 먼저 읽는다: 틀린 명령이 빈 .mshr/를 남기지 않게.
  const ops = editOps(command, rest, values);
  const store = openForEdit();
  if (command === "team" && (rest[0] === "merge" || rest[0] === "rm")) {
    let change;
    try {
      change = editTeam(store, rest[1]!, rest[0] === "merge" ? { into: values.into! } : "remove");
    } catch (err) {
      return patchFailure(err, json);
    }
    const { merged, resume } = change;
    if (resume !== undefined) startWorker(store, resume);
    if (!merged) {
      out(`removed team ${rest[1]}`, { ok: true });
      return 0;
    }
    out(`merged team ${rest[1]} into ${values.into}: ${merged.nodes} node(s)${merged.moved.length ? `, members ${merged.moved.join(", ")}` : ""} moved (work in progress kept)`, {
      ok: true,
      nodes: merged.nodes,
      members: merged.moved,
    });
    return 0;
  }
  let edit;
  try {
    edit = applyEdits(store, ops);
  } catch (err) {
    return patchFailure(err, json);
  }
  // 맡아 둔 노드가 편집으로 풀렸으면 알린다 (리드에게는 출력으로, 멤버에게는 터미널로).
  const { result, released, resume, source } = edit;
  for (const { id, by, session } of released) await tellReleased(store, id, by, session);
  const releasedText =
    released.length > 0 ? ` claims released: ${released.map(({ id, by, client }) => `${id}${by ? ` [${by}]` : client ? ` [${client} subagent]` : ""}`).join(", ")}.` : "";
  const mine = released.filter(({ by }) => !by);
  const stopFirst = mine.length > 0 ? stopReleasedWork(mine) : undefined;
  const started = resume !== undefined;
  if (started) startWorker(store, resume);
  const reset = result.reset.length > 0 ? ` will re-evaluate: ${result.reset.join(", ")}.` : "";
  const removed = result.removed.length > 0 ? ` removed: ${result.removed.join(", ")}.` : "";
  const src = source !== "-" ? source : undefined;
  // rerun은 그래프를 바꾸지 않으니 파일 저장을 권하지 않는다.
  const changesGraph = ops.some((op) => op.op !== "rerun");
  const save = src && changesGraph ? ` (${src} no longer matches; save with: ${mshCommand("export")} ${src})` : "";
  out(`applied ${ops.length} op(s).${reset}${removed}${releasedText}${stopFirst ? ` ${stopFirst}` : ""}${save} next: ${mshCommand(started ? "wait" : "run")}`, {
    ok: true,
    reset: result.reset,
    removed: result.removed,
    released: released.map(({ id }) => id),
    ...(stopFirst ? { stopFirst } : {}),
  });
  return 0;
};

export const graphCommands: Record<string, CommandHandler> = {
  init({ out, opened }) {
    const store = opened(Store.init(process.cwd()));
    out(`initialized ${store.dir}`, { ok: true, dir: store.dir });
    return 0;
  },

  plan({ rest, values, json, out, openOrInit }) {
    return planCommand(rest[0], values.replace === true, json, openOrInit, out, values.strict);
  },

  async run({ values, out, requireStore, startWorker }) {
    const store = requireStore();
    const run = beginRun(store);
    if (!run) throw new UsageError(`no graph. run \`${mshCommand("plan")} <file>\` first`);
    const { planId: plan, wasRunning, held } = run;
    if (values.foreground) {
      const signal = await workerMain(store, { agentEnv: mshOnPath(store) }, plan);
      const events = store.events();
      const state = deriveState(events);
      if (values.strict) {
        const outcome = runOutcome(state);
        out(renderStatus(state, events), { ...statusJson(state), outcome });
        if (signal) return signalExit(signal);
        return outcome === "done" ? 0 : outcome === "failed" ? 1 : 3;
      }
      out(renderStatus(state, events), statusJson(state));
      if (signal) return signalExit(signal);
    } else {
      startWorker(store, plan);
      const kept = held.length ? ` still assigned, not handed out again: ${held.join(", ")} (if its worker is gone: ${mshCommand("release")} <id>).` : "";
      out(`${wasRunning ? "re-evaluating with the current files" : "started"}.${kept} next: ${mshCommand("wait")}`, { ok: true, held });
    }
    return 0;
  },

  async __worker({ rest, requireStore }) {
    if (rest.length !== 1 || !validPlanId(rest[0]!)) throw new UsageError("__worker needs a valid plan ID");
    const store = requireStore();
    const ads = await memberAdapters(store);
    const signal = await workerMain(store, { agentEnv: mshOnPath(store), onTick: () => throttledReconcile(store, ads) }, rest[0]);
    return signal ? signalExit(signal) : 0;
  },

  async stop({ rest, out, requireStore }) {
    const store = requireStore();
    const r = await stopRun(store, rest);
    const ok = r.left.length === 0 && r.worker === undefined && r.warning === undefined;
    const what = r.stopped.length ? `stopped: ${r.stopped.join(", ")}` : "nothing was running";
    const next = rest.length
      ? `run again: ${mshCommand(`rerun ${rest.join(" ")}`)}`
      : r.paused ? `the graph is on hold. continue: ${mshCommand("run")}` : "";
    out(
      [
        [what, next].filter(Boolean).join(". "),
        ...r.left.map((p) => `could not end pid ${p.pid} (${p.node}); check it yourself`),
        ...(r.worker !== undefined ? [`the worker (pid ${r.worker}) has not exited yet`] : []),
        ...(r.warning ? [r.warning] : []),
      ].join("\n"),
      { ok, ...r },
    );
    return ok ? 0 : 1;
  },

  worktrees({ rest, out, requireStore }) {
    // 남긴 worktree만 다룬다: 살아 있는 멤버 세션과 실행 중인 노드는 건드리지 않는다.
    const store = requireStore();
    const graph = deriveState(store.events()).graph;
    if (rest[0] === "clean") {
      const { cleaned, still } = retryKeptWorktrees(store, graph ? sharePaths(graph) : []);
      const lines = [`cleaned ${cleaned.length} kept worktree(s)${cleaned.length ? `: ${cleaned.map((k) => k.path).join(", ")}` : ""}`, ...still];
      out(lines.join("\n"), { ok: still.length === 0, cleaned: cleaned.map((k) => k.path), still });
      return still.length === 0 ? 0 : 1;
    }
    const kept = keptWorktrees(store);
    out(kept.length === 0 ? "no kept worktrees" : kept.map((k) => `${k.path}  (${k.owner}): ${k.error}`).join("\n") + `\nretry: ${mshCommand("worktrees clean")}`, { kept });
    return 0;
  },

  gc({ values, explicitDir, pinGraph, out, requireStore }) {
    const store = requireStore();
    let days: number | undefined;
    if (values.days !== undefined) {
      days = Number(values.days);
      if (values.days.trim() === "" || !Number.isFinite(days) || days < 0) throw new UsageError("--days must be a non-negative number");
    }
    const r = gcStore(store, { dryRun: values["dry-run"] === true, kept: values.kept === true, ...(days !== undefined ? { days } : {}) });
    out(gcText(r, store, { kept: values.kept === true, days: values.days, dir: explicitDir, pinGraph }), r);
    return 0;
  },

  unlock({ values, out, requireStore }) {
    const who = requireStore().unlock(values["corrupt-worker"]);
    out(who ? `removed stale ownership record (${who})` : "no graph lock", { ok: true, removed: who ?? null });
    return 0;
  },

  async wait({ values, out, requireStore, warnWorker }) {
    const store = requireStore();
    const timeoutMs = Number(values.timeout ?? 60) * 1000;
    // 지난번 wait가 반환한 뒤에 생긴 실패부터 알린다 (wait 사이에 난 실패도 놓치지 않게).
    const start = readCursor(store);
    const deadline = Date.now() + timeoutMs;
    const ads = await memberAdapters(store);
    for (;;) {
      throttledReconcile(store, ads);
      const result = pollWait(store, start, deadline, warnWorker);
      if (result) {
        const { reason, failedRequired, waitingForSlot, askingToUse, signals, messages, replies, events, state } = result;
        const sig = signals.map((s) => `! ${describeSignal(s)}`).join("\n");
        // 답이 필요한 질문은 상태 표에 늘 나온다. 여기서는 새로 온 알림만 보탠다.
        const told = messages.filter((m) => !m.question).flatMap(renderLeadMessage).map((l) => `\n${l}`).join("")
          + replies.map((r) => `\n${renderUserReply(r)}`).join("");
        const slot = waitingForSlot.length ? `\nready, waiting for a free subagent: ${waitingForSlot.join(", ")}. if you have one: ${mshCommand("next")}` : "";
        // 답이 올 때까지 멈춰 있을 뿐이라, 리드가 그 에이전트를 멈췄다고 보고 끝내거나 다시 맡기지 않게 한다.
        const tools = askingToUse.map(({ tool, node }) => `\n${node ? `node ${node}` : "a subagent"} waits for the user's OK in the app before it uses ${tool}. it goes on once they answer: do not stop it or redo its work`).join("");
        out(`${reasonText(reason)}${slot}${tools}${sig ? `\n${sig}` : ""}${told}\n${renderStatus(state, events)}`, { reason, failedRequired, waitingForSlot, ...(askingToUse.length ? { askingToUse } : {}), signals, messages, ...(replies.length ? { replies } : {}), ...statusJson(state) });
        return 0;
      }
      await sleep(200);
    }
  },

  add: editCommand,
  assign: editCommand,
  team: editCommand,
  rm: editCommand,
  dep: editCommand,
  rerun: editCommand,
  impact: previewCommand,
  patch: context => context.values["dry-run"] ? previewCommand(context) : editCommand(context),

  export({ rest, json, out, requireStore }) {
    // 편집 명령(add/dep/rm/patch)으로 바뀐 그래프를 파일로 되돌린다. 리뷰가 펼친 노드는 빼고 review 필드로 남긴다.
    const store = requireStore();
    const graph = deriveState(store.events()).graph;
    if (!graph) throw new UsageError("no graph");
    const nodes = Object.fromEntries(Object.entries(graph.nodes).filter(([, n]) => n.reviewOf === undefined));
    const { templates: _templates, planned: _planned, ...clean } = graph;
    const exported = { ...clean, nodes };
    const yamlText = stringifyYaml(exported);
    if (rest[0]) {
      writeFileSync(rest[0], yamlText);
      out(`wrote ${rest[0]}`, { ok: true, file: rest[0] });
    } else process.stdout.write(json ? JSON.stringify(exported) + "\n" : yamlText);
    return 0;
  },

  graph({ out, requireStore }) {
    const state = deriveState(requireStore().events());
    out(renderMermaid(state), { graph: state.graph });
    return 0;
  },

  status({ out, requireStore }) {
    const events = requireStore().events();
    const state = deriveState(events);
    out(renderStatus(state, events), statusJson(state));
    return 0;
  },

  async map({ values, json, out, requireStore, startWorker }) {
    const store = requireStore();
    if (values.serve) {
      if (values.out) throw new UsageError("give either --serve or --out, not both");
      // 멤버는 사용자의 답을 기록하지 않는다 (msh approve와 같다).
      if (process.env.MSHR_MEMBER) throw new UsageError("a member session does not serve the map: only the user answers on it");
      let stop = () => {};
      const stopped = new Promise<void>((resolve) => { stop = resolve; });
      const { url, close } = await serveMap(store, VERSION, createReplier(startWorker), { ms: SERVE_IDLE_MS, stop });
      process.once("SIGINT", stop).once("SIGTERM", stop);
      if (values.open) openFile(url);
      out(`map: ${url}\nThis address lets whoever opens it answer as the user, so give it only to the user. It stops with Ctrl-C, or after an hour with no page open.`, { ok: true, url });
      await stopped;
      await close();
      return 0;
    }
    const data = buildMapData(store.events(), store.graph);
    if (!data) throw new UsageError(`no graph: ${mshCommand("plan")} first`);
    if (json && !values.out) {
      console.log(JSON.stringify(data));
      return 0;
    }
    const html = renderMapHtml(data, embedImages(store.root, data));
    if (values.out === "-") {
      process.stdout.write(html);
      return 0;
    }
    const file = resolve(values.out ?? join(store.dir, "map.html"));
    writeFileSync(file, html);
    if (values.open) openFile(file);
    out(`wrote ${relative(process.cwd(), file) || file}${values.open ? "" : ` (open it in a browser, or ${mshCommand("map --open")})`}`, { ok: true, file });
    return 0;
  },

  budget({ values, out, requireStore, startWorker }) {
    const store = requireStore();
    const before = deriveState(store.events());
    if (!before.graph) throw new UsageError(`no graph: ${mshCommand("plan")} first`);
    if (values.usd !== undefined || values.runs !== undefined || values.clear) {
      const num = (v: string | undefined, name: string) => {
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!(n > 0)) throw new UsageError(`--${name} must be a positive number`);
        return n;
      };
      const usd = num(values.usd, "usd");
      const runs = num(values.runs, "runs");
      const budget = values.clear ? null : { ...(usd !== undefined ? { usd } : {}), ...(runs !== undefined ? { agentRuns: runs } : {}) };
      const resume = updateBudget(store, budget);
      if (resume !== undefined) startWorker(store, resume);
    }
    const after = deriveState(store.events());
    const use = budgetUse(store.events());
    const over = overBudget(after.graph?.budget, use);
    out(`budget: ${describeBudget(after.graph?.budget, use)}${over ? `\nreached: ${over}. new agent runs are on hold until you raise it (${mshCommand("budget")} --usd n / --runs n)` : ""}`, {
      budget: after.graph?.budget ?? null,
      spent: use,
      reached: over,
    });
    return 0;
  },

  why({ rest, out, requireStore }) {
    const store = requireStore();
    const id = needId(rest);
    const state = deriveState(store.events());
    if (!state.graph?.nodes[id]) throw new UsageError(`unknown node: ${id}`);
    const e = explainNode(store, state, id);
    out(renderExplanation(e), e);
    return 0;
  },

  show({ rest, values, json, out, requireStore }) {
    const store = requireStore();
    const id = needId(rest);
    const state = deriveState(store.events());
    const node = state.graph?.nodes[id];
    const ns = state.nodes.get(id);
    if (!node || !ns) throw new UsageError(`unknown node: ${id}`);
    if (values.log) {
      let log = "";
      try {
        if (hasCurrentLog(ns)) log = readFileSync(store.logPath(id), "utf8");
      } catch {
        // 아직 로그 없음
      }
      if (json) console.log(JSON.stringify({ id, log }));
      else process.stdout.write(log);
      return 0;
    }
    const lines = [
      `${id} (${nodeKind(node)}): ${ns.status}`,
      ...(node.title ? [`title: ${oneLine(node.title)}`] : []),
      node.approve !== undefined ? `approve: ${node.approve}` : node.run !== undefined ? `run: ${node.run}` : `agent: ${node.agent}`,
      `needs: ${(node.needs ?? []).join(", ") || "-"}`,
      ...(ns.summary ? ["summary:", ...ns.summary.split("\n").map((l) => `  ${l}`)] : []),
      ...pendingApprovals(state).filter((a) => a.id === id).flatMap(renderApproval),
      `full output: ${mshCommand("show")} ${id} --log`,
    ];
    out(lines.join("\n"), { id, node, state: publicNodeState(ns) });
    return 0;
  },
};

/** 페이지가 닫힌 채 남은 서버를 정리한다. 열린 페이지는 계속 읽으므로 끊기지 않는다. */
const SERVE_IDLE_MS = 60 * 60 * 1000;

/** 신호로 끝난 실행의 종료 코드 (셸 관례: 128 + 번호). */
const signalExit = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

/** msh gc의 사람용 출력. */
function gcText(r: GcResult, store: Store, opts: { kept: boolean; days?: string; dir?: string; pinGraph: boolean }): string {
  const parts: [number, string, string][] = [
    [r.cacheRemoved.length, "cache entry", "cache entries"],
    [r.runDirsRemoved.length, "run folder of a removed node", "run folders of removed nodes"],
    [r.claimFilesRemoved.length, "file of an earlier claim", "files of earlier claims"],
    [r.tmpFilesRemoved.length, "temp file", "temp files"],
    [r.cleanRefsRemoved.length, "orphaned refs/mshr/clean ref", "orphaned refs/mshr/clean refs"],
    [r.planRefsRemoved.length, "orphaned refs/mshr/plans ref", "orphaned refs/mshr/plans refs"],
    [r.keptRefsRemoved.length, "refs/mshr/kept ref", "refs/mshr/kept refs"],
  ];
  const graphArg = opts.pinGraph ? (store.graph ?? "main") : store.graph;
  const baseCmd = opts.dir ? mshCommand("gc", store.graph ?? "main", opts.dir) : mshCommand("gc", graphArg);
  const gitCmd = opts.dir ? `git -C ${shellQuote(opts.dir)}` : "git";
  const daysFlag = opts.days !== undefined ? ` --days ${shellQuote(opts.days)}` : "";
  const found = parts.filter(([n]) => n > 0).map(([n, one, many]) => `  ${n} ${n === 1 ? one : many}`);
  const lines = found.length === 0 ? ["nothing to clean"] : [r.dryRun ? "would remove:" : "removed:", ...found];
  if (r.dryRun && found.length > 0) lines.push(`run ${baseCmd}${daysFlag}${opts.kept ? " --kept" : ""} without --dry-run to remove them`);
  if (r.keptRefs.length > 0 && !opts.kept) {
    lines.push(`kept refs: ${r.keptRefs.length} preserved (inspect with \`${gitCmd} for-each-ref ${keptRefPrefix(store.root)}\`, or run \`${baseCmd}${daysFlag} --kept\` to delete)`);
  }
  return lines.join("\n");
}

function reasonText(reason: string): string {
  switch (reason) {
    case "agent":
      return `agent node ready. next: ${mshCommand("next")}`;
    case "failed":
      return `a node failed. inspect: ${mshCommand("show")} <id> --log`;
    case "approval":
      return "the user's approval is needed (see below)";
    case "message":
      return "a worker has a message for you (see below)";
    case "reply":
      return "the user answered on the run map (see below)";
    case "done":
      return "all nodes finished";
    case "stopped":
      return `the run is stopped. continue: ${mshCommand("run")}`;
    case "idle":
      return "nothing is running and nothing can start";
    case "org":
      return `the team setup needs a decision (see signals). check: ${mshCommand("org")}`;
    case "long-claim":
      return "a subagent has held its node for a long time (see below)";
    case "budget":
      return `the budget is used up; new agent runs are on hold. raise it (${mshCommand("budget")} --usd n / --runs n) or stop`;
    default:
      return `still running (timeout). next: ${mshCommand("wait")}`;
  }
}

/** 기본 앱으로 파일이나 주소를 연다 (실패해도 경로는 이미 알렸다). */
function openFile(file: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  try {
    spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } catch {
    // 열 수 없는 환경
  }
}
