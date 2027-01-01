import {
  answerApproval,
  claimNext,
  completeAgent,
  deriveState,
  failAgent,
  questionState,
  addQuestion,
  type Store,
  currentPlan,
  validPlanId,
  type NodeSpec,
  mshCommand,
  loadMembers,
  addNote,
  readNotes,
  transition,
  checkAssignment,
  type Claim,
  type Caller,
  currentSession,
  finishCommands,
  listFiles,
  takeNextStep,
  handedPrompt,
  readyLeadNodes,
  NEXT_WAIT_MS,
  type ClaimedClientTask,
} from "@mshr/core";
import { inHeadlessRun, list, needId, readInput, UsageError } from "./input.js";
import { nextForClient } from "./clients.js";
import { talkCommandHandlers, askFromStep } from "./commands-talk.js";
import { renderInbox, renderTask } from "./render.js";
import { adapterFor, memberAdapters, membersDown, membersUp, moveMember, orgView, taskText, throttledReconcile, work } from "./members.js";
import { setTimeout as sleep } from "node:timers/promises";
import type { CommandHandler } from "./index.js";

export const agentCommands: Record<string, CommandHandler> = {
  ...talkCommandHandlers,

  async work({ values, out, requireStore }) {
    const store = requireStore();
    if (!values.as) throw new UsageError(`usage: ${mshCommand("work")} --as <member> [--session id] [--team t --role r]`);
    const r = await work(store, callerOf(values.as, values.session)!, { team: values.team, roles: values.role ? list(values.role) : undefined }, Number(values.timeout ?? 120));
    out(r.text, r.data);
    return 0;
  },

  task({ rest, values, out, requireStore }) {
    // 넘겨받은 서브에이전트: 배정을 쥔 동안 자기 할 일을 그대로 꺼낸다.
    if (values.claim !== undefined) {
      const id = needId(rest);
      const prompt = handedPrompt(requireStore(), id, values.claim);
      if (prompt === undefined) throw new UsageError(`${id} was not handed to a subagent. Without --claim, ${mshCommand("task")} ${id} prints it`);
      out(prompt.trimEnd(), { id, prompt });
      return 0;
    }
    // 멤버 터미널에서는 --as를 생략해도 그 멤버 세션으로 본다 (리드로 보지 않는다).
    const r = taskText(requireStore(), needId(rest), callerOf(values.as, values.session));
    out(r.text, r.data);
    return 0;
  },

  release({ rest, values, out, requireStore }) {
    const store = requireStore();
    if (rest.length === 0) needId(rest);
    const claim = values.claim;
    if (claim !== undefined && (!claim || rest.length !== 1)) throw new UsageError("release --claim needs one node id and a nonempty token");
    const target = claim === undefined ? { ids: rest } : { claims: [{ id: rest[0]!, claim }] };
    const events = transition(store, { type: "revoke", ...target, reason: "msh release" });
    const released = events.flatMap((e) => (e.type === "release" ? e.ids : []));
    out(released.length > 0 ? `released ${released.join(", ")}` : "nothing to release (no matching claim)", { ok: true, released });
    return 0;
  },

  async members({ rest, values, out, requireStore, startWorker }) {
    const store = requireStore();
    const sub = rest[0] ?? "list";
    let r;
    if (sub === "up") {
      if (!values.team || !values.role) {
        throw new UsageError(`usage: ${mshCommand("members")} up --team <t> --role <r[,r2]> [-n 1] [--agent claude] [--term tmux]`);
      }
      const plan = currentPlan(store.events())?.id;
      r = await membersUp(store, {
        team: values.team,
        roles: list(values.role),
        count: Number(values.count ?? 1),
        agent: values.agent ?? "claude",
        term: values.term ?? "tmux",
        group: values.group ?? defaultGroup(store.root),
      });
      startWorker(store, plan);
    } else if (sub === "down") {
      r = await membersDown(store, { team: values.team, names: rest.slice(1) });
    } else {
      throttledReconcile(store, await memberAdapters(store));
      r = orgView(store);
    }
    out(r.text, r.data);
    return 0;
  },

  note({ values, out, requireStore, text }) {
    const store = requireStore();
    if (!values.role || !text()) throw new UsageError(`usage: ${mshCommand("note")} --role <r> "text"|--file f [--as me]`);
    addNote(store, values.role, text(), values.as ?? "lead");
    out(`noted for role ${values.role}`, { ok: true });
    return 0;
  },

  notes({ values, out, requireStore }) {
    const store = requireStore();
    if (!values.role) throw new UsageError(`usage: ${mshCommand("notes")} --role <r>`);
    const text = readNotes(store, values.role, 100_000);
    out(text || `no notes for role ${values.role}`, { role: values.role, notes: text });
    return 0;
  },

  async ask(context) {
    const { values, out, requireStore, startWorker, text } = context;
    // 배정을 쥔 에이전트의 질문은 리드, 사용자, 다른 작업에게 간다. --role은 팀 멤버가 역할에게 묻는 것이다 (질문이 노드가 된다).
    if (values.role === undefined) return askFromStep(context);
    const store = requireStore();
    if (!values.role || !text()) throw new UsageError(`usage: ${mshCommand("ask")} --role <r> "question"|--file f [--as me] [--wait]`);
    const question = addQuestion(store, values.role, text(), callerOf(values.as, values.session), values.wait);
    if (!question) throw new UsageError("no graph");
    const { id, planId: plan } = question;
    startWorker(store, plan);
    if (!values.wait) {
      out(`asked ${id}. the answer is sent to you and added to the ${values.role} notes. check: ${mshCommand("show")} ${id}`, { id });
      return 0;
    }
    const deadline = Date.now() + Number(values.timeout ?? 600) * 1000;
    for (;;) {
      const ns = questionState(store, question);
      if (ns.kind === "replanned") throw new UsageError(`the plan was replaced while waiting for ${id}`);
      if (ns.kind === "removed") throw new UsageError(`question ${id} was removed or replaced while waiting`);
      if (ns.answered) {
        out(`${id} ${ns.status}:\n${ns.summary ?? ""}`, { id, status: ns.status, answer: ns.summary });
        return 0;
      }
      if (Date.now() >= deadline) {
        out(`no answer yet for ${id}. check later: ${mshCommand("show")} ${id}`, { id, status: ns?.status });
        return 0;
      }
      await sleep(1000);
    }
  },

  async org({ out, requireStore }) {
    const store = requireStore();
    throttledReconcile(store, await memberAdapters(store));
    const r = orgView(store);
    out(r.text, r.data);
    return 0;
  },

  move({ rest, values, out, requireStore }) {
    const store = requireStore();
    if (!values.team) throw new UsageError(`usage: ${mshCommand("move")} <member> --team <t> [--role r]`);
    const r = moveMember(store, needId(rest), values.team, values.role ? list(values.role) : undefined);
    out(r.text, r.data);
    return 0;
  },

  next({ rest, values, out, requireStore }) {
    const store = requireStore();
    if (values.all && rest.length) throw new UsageError("next --all does not accept a node id");
    if (rest.length > 1) throw new UsageError("next accepts at most one node id");
    if (values.all) return nextForClient(store, {
      all: true, client: values.client, limit: values.limit, more: values.more, subagent: values.subagent, provider: values.provider, workflow: values.workflow === true,
    }, out);
    if (values.provider !== undefined) throw new UsageError("--provider requires next --all");
    if (values.workflow) throw new UsageError("--workflow requires next --all --client t3code");
    if (values.limit !== undefined) throw new UsageError("--limit requires next --all");
    if (values.more !== undefined) throw new UsageError("--more requires next --all");
    if (values.subagent !== undefined) throw new UsageError("--subagent requires next --all");
    if (values.client !== undefined) {
      const unsupported = Object.keys(values).find(key => !["dir", "graph", "json", "client"].includes(key));
      if (unsupported) throw new UsageError(`next --client does not accept --${unsupported}`);
      return nextForClient(store, { client: values.client, only: rest[0] }, out);
    }
    const task = claimNext(store, { only: rest[0] });
    if (!task) {
      out("no agent node is ready", { task: null });
      return 0;
    }
    // 리드가 하나를 직접 하는 동안 나머지가 서 있지 않게 한다.
    const alsoReady = readyLeadNodes(deriveState(store.events()));
    const beside = alsoReady.length ? `also ready, and can run at the same time: ${listFiles(alsoReady)}. What you do yourself runs one after another. Unless they take under a minute, hand them to subagents before you start on ${task.id}: ${mshCommand("next")} --all --json` : undefined;
    out([renderTask(task), ...(beside ? ["", beside] : [])].join("\n"), { task, commands: finishCommands(task), ...(beside ? { alsoReady, hint: beside } : {}) });
    return 0;
  },

  async done({ rest, values, out, requireStore, startWorker, fileText }) {
    const store = requireStore();
    const id = needId(rest);
    const events = store.events();
    const before = deriveState(events);
    // 대상과 배정을 먼저 확인한다. 아니면 --file, --result-file, --output을 읽지 않고 끝낸다.
    const claim = claimOf(before, id, values.claim, values.takeover, values.plan, "done");
    const summary = fileText() ?? values.summary;
    let result: unknown;
    const raw = values["result-file"] !== undefined ? readInput(values["result-file"]) : values.result;
    const output = values.output ? readInput(values.output) : undefined;
    if (raw !== undefined) {
      try {
        result = JSON.parse(raw);
      } catch (e) {
        throw new UsageError(`--result is not valid JSON: ${(e as Error).message}`);
      }
    }
    // 쥔 멤버의 worktree 반영은 core가 배정의 일부로 한다 (검증 → 반영 예정 → 반영 → 체크포인트 → 완료).
    const r = completeAgent(store, id, { ...claim, summary, output, ...(result !== undefined ? { result } : {}), next: values.next });
    if (r.unread) {
      const { items, unanswered } = r.unread;
      const why = items.length ? "messages arrived while you worked" : "someone still waits for your answer";
      const owes = unanswered.length || items.some((m) => m.kind === "question") ? " Answer the questions: what you leave open goes to the lead." : "";
      out(`${id} is not finished yet: ${why}.\n${renderInbox(store, r.unread, values.claim!)}\nAct on this if it changes your work.${owes} Then run the same msh done command again.`, { ok: false, unread: items, unanswered });
      return 1;
    }
    startWorker(store, currentPlan(events)?.id);
    if (r.failed) {
      out(`${id} failed: ${r.failed}`, { ok: false, reason: r.failed });
      return 1;
    }
    await deliverAnswer(store, before.graph?.nodes[id], id, summary ?? "done");
    if (values.next && values.claim !== undefined) {
      const { text, task } = await nextStep(store, values.claim);
      out(`${id} done. ${text}`, { ok: true, task });
      return 0;
    }
    out(`${id} done. next: ${mshCommand("wait")}`, { ok: true });
    return 0;
  },

  approve: recordAnswer(true),
  reject: recordAnswer(false),

  fail({ rest, values, out, requireStore, startWorker, fileText }) {
    const store = requireStore();
    const id = needId(rest);
    const events = store.events();
    const claim = claimOf(deriveState(events), id, values.claim, values.takeover, values.plan, "fail");
    failAgent(store, id, { ...claim, reason: fileText() ?? values.reason });
    startWorker(store, currentPlan(events)?.id);
    out(`${id} failed`, { ok: true });
    return 0;
  },
};

/** 사용자의 답을 기록한다 (msh approve / msh reject). 멤버 세션은 사용자와 이야기하지 않으므로 받지 않는다. */
function recordAnswer(approved: boolean): CommandHandler {
  return ({ rest, values, out, requireStore, startWorker, fileText }) => {
    const store = requireStore();
    const id = needId(rest);
    const text = (fileText() ?? (approved ? values.answer : values.reason))?.trim();
    const command = approved ? "approve" : "reject";
    if (!values.ask || !text) {
      throw new UsageError(`usage: ${mshCommand(command)} <id> --ask <ask id> ${approved ? '[--option "<the one they picked>"] --answer' : "--reason"} "<what the user said>"|--file f (${mshCommand("status")} prints the exact command)`);
    }
    if (process.env.MSHR_MEMBER || inHeadlessRun(store)) throw new UsageError(`only the lead records the user's answer; tell the lead what ${id} needs`);
    if ((values.option?.length ?? 0) > (approved ? 1 : 0)) throw new UsageError(approved ? "--option takes the one choice the user picked" : "--option goes with msh approve. To reject every choice, say why in --reason");
    const plan = currentPlan(store.events())?.id;
    const r = answerApproval(store, id, { ask: values.ask, approved, text, choice: values.option?.[0] });
    startWorker(store, plan);
    if (r.reasked) {
      const what = r.changed.length ? `files changed after the question was asked: ${listFiles(r.changed)}.` : "what it depends on changed after the question was asked.";
      const again = r.rechecks.length ? ` ${r.rechecks.join(", ")} will run again first. Then ask` : " Ask";
      out(`${id}: the approval was not recorded, because ${what}${again} the user again, and tell them what changed: ${mshCommand("wait")}`, { ok: false, reasked: true, changed: r.changed, rechecks: r.rechecks });
      return 1;
    }
    const sent = r.sentBack.length ? ` sent back to ${r.sentBack.join(", ")} with the reason.` : "";
    out(`${id} ${approved ? "approved" : "rejected"}${values.option ? ` with ${JSON.stringify(values.option[0])}` : ""}.${sent} next: ${mshCommand("wait")}`, { ok: true, sentBack: r.sentBack });
    return 0;
  };
}

/** 작업을 끝낸 서브에이전트에게 이어서 할 작업을 준다. 앞 작업은 이미 기록됐으므로, 주지 못해도 done은 성공이다. */
async function nextStep(store: Store, claim: string): Promise<{ text: string; task: Pick<ClaimedClientTask, "id" | "prompt" | "releaseCommand"> | null }> {
  const deadline = Date.now() + NEXT_WAIT_MS;
  const none = "There is no other step for you. End your reply now.";
  try {
    for (;;) {
      const next = takeNextStep(store, claim, Date.now() >= deadline);
      if (next.kind === "none") return { text: none, task: null };
      if (next.kind === "task") {
        const { id, prompt, releaseCommand } = next.task;
        return { text: `Your next step is ${id}. If it does not suit you, put it back and end your reply: ${releaseCommand}\n\n${prompt}`, task: { id, prompt, releaseCommand } };
      }
      await sleep(300);
    }
  } catch (e) {
    return { text: `The next step could not be handed over (${(e as Error).message}). ${none}`, task: null };
  }
}

/**
 * 명령을 부른 멤버 세션: 이름(--as, 없으면 MSHR_MEMBER)과 세션 id(--session, 없으면 그 멤버 터미널의 MSHR_SESSION).
 * 둘 다 없으면 리드다. 세션 id의 해석은 core가 한다.
 */
function callerOf(as: string | undefined, session: string | undefined): Caller | undefined {
  const name = as ?? process.env.MSHR_MEMBER;
  if (name === undefined) return undefined;
  const sid = session ?? (process.env.MSHR_MEMBER === name ? process.env.MSHR_SESSION : undefined);
  return { name, ...(sid ? { session: sid } : {}) };
}

/** msh ask로 만든 질문 노드가 끝나면 물어본 멤버의 터미널에 답을 넣어 준다. */
async function deliverAnswer(store: Store, node: NodeSpec | undefined, id: string, answer: string): Promise<void> {
  if (!node?.askedBy) return;
  // 물어본 그 세션에만 보낸다 (같은 이름의 새 세션은 그 질문을 모른다).
  const m = currentSession(loadMembers(store), { name: node.askedBy, session: node.askedSession });
  if (!m?.term || !m.target) return;
  try {
    const adapter = await adapterFor(m.term);
    adapter.send(m.target, `[msh] Answer to your question ${id}: ${answer.replace(/\s+/g, " ").slice(0, 600)}`);
  } catch {
    // 전달 실패: msh show로 볼 수 있다
  }
}

/** 멤버가 맡은 노드가 풀렸다: 하던 일을 멈추고 다시 받으라고 알린다. */
export async function tellReleased(store: Store, id: string, by: string | undefined, session: string | undefined): Promise<void> {
  if (!by) return;
  // 배정을 쥐었던 그 세션의 터미널에만 알린다.
  const m = currentSession(loadMembers(store), { name: by, session });
  if (!m?.term || !m.target) return;
  try {
    (await adapterFor(m.term)).send(m.target, `[msh] Your task ${id} was reset by a change to the graph. Stop working on it and run: ${mshCommand("work")} --as ${by}`);
  } catch {
    // 전달 실패: 멤버가 done 할 때 거절된다
  }
}

/**
 * done/fail의 배정: --claim의 token, 또는 --takeover(리드가 지금 맡아서 끝낸다).
 * 노드가 없거나 agent 노드가 아니면 여기서 끝낸다 (파일을 읽기 전에).
 */
function claimOf(state: ReturnType<typeof deriveState>, id: string, claim: string | undefined, take: boolean | undefined, planId: string | undefined, verb: "done" | "fail"): Claim {
  if (state.graph?.nodes[id]?.approve !== undefined) throw new UsageError(`${id} is an approval: ask the user, then use ${mshCommand("approve")} or ${mshCommand("reject")} (${mshCommand("show")} ${id})`);
  if (state.graph?.nodes[id]?.agent === undefined || !state.nodes.has(id)) throw new UsageError(`not an agent node: ${id}`);
  if (claim !== undefined && take) throw new UsageError("give either --claim or --takeover, not both");
  // 파일을 읽기 전에 배정부터 본다 (지난 배정이면 Refusal). core가 잠금 안에서 한 번 더 확인한다.
  if (claim !== undefined || take) {
    if (take && (!planId || !validPlanId(planId))) {
      throw new UsageError(`--takeover requires --plan <id> from the task you reviewed. Check ${mshCommand("task")} ${id} before taking it over.`);
    }
    if (!take && planId !== undefined) throw new UsageError("--plan is only used with --takeover");
    const assignment: Claim = claim !== undefined ? { claim } : { takeover: true, planId: planId! };
    checkAssignment(state, id, assignment, verb);
    return assignment;
  }
  const ns = state.nodes.get(id)!;
  throw new UsageError(
    `${mshCommand("done")}/fail needs the claim token of your assignment: --claim <token> (${mshCommand("next")} and ${mshCommand("work")} print the exact command). ` +
      `To finish ${id} yourself (it is ${ns.status}${ns.claimedBy ? `, held by ${ns.claimedBy}` : ""}), review ${mshCommand("task")} ${id} and use --takeover --plan <id>.`,
  );
}

/** 터미널 그룹 이름: 프로젝트마다 따로 (tmux 세션 이름에 못 쓰는 . 과 : 는 바꾼다). */
function defaultGroup(root: string): string {
  const base = root.split(/[\\/]/).filter(Boolean).pop() ?? "project";
  return `mshr-${base.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}
