import { setTimeout as sleep } from "node:timers/promises";
import { answerMessage, currentPlan, deferAnswer, deriveState, handBack, inboxReady, leadMessages, mshCommand, readInbox, sendMessage, type QuestionDetail, type Store } from "@mshr/core";
import { TALK_WAIT_SECONDS } from "./argv.js";
import type { CommandHandler } from "./index.js";
import { inHeadlessRun, needId, UsageError } from "./input.js";
import { LATE_ANSWER, renderInbox, renderLeadMessage, renderQuestion, workerCommand } from "./render.js";

type Context = Parameters<CommandHandler>[0];

/** 에이전트끼리 말하는 명령 (규칙은 core의 talk.ts). --claim이 있으면 그 작업을 하는 에이전트, 없으면 리드다. */

/** 첫 인자(받는 쪽, 말 번호)를 뺀 나머지가 글이다. */
const body = ({ rest, fileText }: Context) => (fileText() ?? rest.slice(1).join(" ")).trim();

/** 멤버 터미널이나 헤드리스 실행에서 토큰을 빠뜨린 말이 리드의 말로 나가지 않게 한다. */
function claimOf({ values, command }: Context, store: Store): string | undefined {
  if (values.claim === "") throw new UsageError("--claim needs the token from your task");
  if (values.claim === undefined && process.env.MSHR_MEMBER) throw new UsageError(`${mshCommand(command)} from a member needs --claim <token> of the task it holds`);
  if (values.claim === undefined && inHeadlessRun(store)) throw new UsageError(`msh ${command} from a step needs --claim <token>, as in the commands of your prompt`);
  return values.claim;
}

/** 답할 쪽이 볼 맥락. --recommend는 1부터 센다. */
function detailFrom({ context, option, recommend }: Context["values"]): QuestionDetail {
  if (recommend !== undefined && !(Number(recommend) >= 1 && Number(recommend) <= (option?.length ?? 0) && Number.isInteger(Number(recommend)))) {
    throw new UsageError("--recommend takes the number of one of the --option values (1 is the first)");
  }
  return { context, options: option, ...(recommend !== undefined ? { recommended: Number(recommend) - 1 } : {}) };
}

const waitSeconds = (values: Context["values"]) => Number(values.timeout ?? TALK_WAIT_SECONDS);

/** 읽을 말이 올 때까지 기다렸다가 보여 준다. 답을 기다리는 동안 온 질문에도 돌아온다: 서로 묻고 기다려도 멈추지 않는다. */
async function waitInbox(store: Store, claim: string, seconds: number, out: Context["out"]): Promise<number> {
  const deadline = Date.now() + seconds * 1000;
  while (!inboxReady(deriveState(store.events()), claim) && Date.now() < deadline) await sleep(300);
  const box = readInbox(store, claim);
  // 읽고도 답하지 않은 질문이 있으면 그것부터 다시 보여 준다 (renderInbox).
  const late = box.items.length === 0 && box.unanswered.every((m) => m.promised !== undefined) && box.waitingFor.length > 0;
  const text = late
    ? [
        `no answer yet to ${box.waitingFor.map((w) => `${w.id} (asked ${w.on})`).join(", ")}. Choose one:`,
        `- keep waiting: ${workerCommand(store, `inbox --claim ${claim} --wait`)}`,
        "- do the parts that do not depend on it, then check again",
        `- if you have waited long and cannot go on, put the step back and end your reply: ${workerCommand(store, `hand-back ${box.id} --claim ${claim}`)}`,
        ...box.unanswered.flatMap((m) => renderQuestion(store, m, claim)),
      ].join("\n")
    : renderInbox(store, box, claim, true);
  out(text, box);
  return 0;
}

const handedBack = (id: string) => `${id} goes back to the graph and starts again once there is an answer. Stop here: do not run msh done, and say in your reply what you finished and what is left.`;

export const askFromStep: CommandHandler = async (context) => {
  const { rest, values, out, requireStore } = context;
  const store = requireStore();
  const text = body(context);
  const claim = claimOf(context, store);
  if (!rest[0] || !text || !claim) {
    throw new UsageError(`usage: ${mshCommand("ask")} lead|user|<step> "question"|--file f --claim <token> [--context "..."] [--option "..."]... [--recommend n] [--wait | --hand-back], or ${mshCommand("ask")} --role <r> "question" [--as me] [--wait]`);
  }
  if (values.wait && values["hand-back"]) throw new UsageError("give either --wait or --hand-back, not both");
  const sent = sendMessage(store, rest[0], text, { token: claim, question: true, handBack: values["hand-back"], ...detailFrom(values) });
  const [target] = sent.to;
  const redirected = sent.forLead && target !== "lead" && target !== "user" ? `nobody is working on ${target} now, so the question went to the lead. ` : "";
  if (values["hand-back"]) {
    out(`${redirected}asked ${sent.id}. ${handedBack("this step")}`, sent);
    return 0;
  }
  if (!values.wait) {
    out(`${redirected}asked ${sent.id}. read the answer: ${workerCommand(store, `inbox --claim ${claim} --wait`)}`, sent);
    return 0;
  }
  // 표준 출력은 마지막 결과(JSON일 수 있다)만 쓴다.
  if (redirected) console.error(`msh: ${redirected.trim()}`);
  return waitInbox(store, claim, waitSeconds(values), out);
};

export const talkCommandHandlers: Record<string, CommandHandler> = {
  tell(context) {
    const { rest, out, requireStore } = context;
    const text = body(context);
    if (!rest[0] || !text) throw new UsageError(`usage: ${mshCommand("tell")} lead|all|<step> "text"|--file f [--claim <token>]`);
    const store = requireStore();
    const sent = sendMessage(store, rest[0], text, { token: claimOf(context, store) });
    const missed = sent.headless.length ? ` If ${sent.headless.join(" or ")} ends without reading it, msh wait tells the lead.` : "";
    out(`told ${sent.to.join(", ")} (${sent.id}). ${sent.forLead ? "msh wait shows it to the lead." : `It is read at the next msh inbox, or before msh done at the latest.${missed}`}`, sent);
    return 0;
  },

  answer(context) {
    const { rest, values, out, requireStore, startWorker } = context;
    const id = rest[0];
    const text = body(context);
    if (!id || !text) throw new UsageError(`usage: ${mshCommand("answer")} <message id> "text"|--file f [--claim <token> [--later]]`);
    const store = requireStore();
    const claim = claimOf(context, store);
    if (values.later) {
      if (claim === undefined) throw new UsageError(`--later is for a worker that was asked. As the lead, leave the question open, or use ${mshCommand("tell")} to say why it takes time`);
      const { asker } = deferAnswer(store, id, text, claim);
      out(`told ${asker} that the answer to ${id} comes later. The question stays open. Once you know: ${workerCommand(store, `answer ${id} "..." --claim ${claim}`)}`, { ok: true, asker, later: true });
      return 0;
    }
    const r = answerMessage(store, id, text, claim);
    // 답을 기다리던 헤드리스 작업은 워커가 다시 시작한다. 헤드리스 실행 안에서는 그 실행을 띄운 워커가 살아 있다.
    if (!inHeadlessRun(store)) startWorker(store, currentPlan(store.events())?.id);
    const next = claim !== undefined ? ""
      : r.handedBack ? ` ${r.asker} can start again and its next worker gets the answer. next: ${mshCommand("wait")}`
      : r.headless ? ` It is still running and reads the answer with msh inbox. next: ${mshCommand("wait")}`
      : ` ${LATE_ANSWER} next: ${mshCommand("wait")}`;
    out(`answered ${r.asker}'s question ${id}.${next}`, { ok: true, ...r });
    return 0;
  },

  async inbox(context) {
    const { values, out, requireStore } = context;
    const store = requireStore();
    const claim = claimOf(context, store);
    if (claim !== undefined) {
      if (values.wait) return waitInbox(store, claim, waitSeconds(values), out);
      const box = readInbox(store, claim);
      out(renderInbox(store, box, claim), box);
      return 0;
    }
    if (values.wait) throw new UsageError(`the lead waits with ${mshCommand("wait")}`);
    const messages = leadMessages(deriveState(store.events()), 0);
    out(messages.flatMap(renderLeadMessage).join("\n") || "no messages for the lead", { messages });
    return 0;
  },

  "hand-back"({ rest, values, out, requireStore }) {
    const id = needId(rest);
    if (!values.claim) throw new UsageError(`usage: ${mshCommand("hand-back")} <id> --claim <token>`);
    const me = handBack(requireStore(), values.claim, id);
    out(handedBack(me.id), { ok: true, id: me.id });
    return 0;
  },
};
