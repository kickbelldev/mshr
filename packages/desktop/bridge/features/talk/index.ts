/** 일을 맡기고, 그 일의 리드와 말한다. */
import { placeOfWork } from "@mshr/project";
import { failure, type Actions, type App, type Replied } from "../../app.js";
import type { AgentName } from "../../entities/agent/agents.js";
import type { Lead } from "../../entities/lead/leads.js";
import { GO_ON } from "../../entities/lead/prompts.js";
import { say } from "../../lib/words.js";

export type TalkOutput = { started: { ok: boolean; note: string } } | Replied;
export interface TalkCommands<Remark> {
  /** apart: 내 폴더를 그대로 두고 worktree에서 고친다. */
  start: { project: string | null; folders: string[]; agent: AgentName; model: string | null; text: string; files: string[]; apart: boolean; review: boolean; skills: string[]; web: boolean; makes: "skill" | null };
  /** 계획대로 시작하라고 한다. */
  begin: object;
  /** 리드에게 하는 말. notes: 결과의 여러 곳에 단 말. id: 이 태스크에 대한 말이다. */
  say: { text: string; files: string[]; notes: Remark[]; id: string | null };
  /** 앱 밖에서 하던 일을 이어서 시킨다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  join: { agent: AgentName; text: string; files: string[]; taken: boolean };
  /** 실패한 태스크를 리드에게 고치라고 하거나, 그대로 다시 돌리라고 한다. */
  mend: { ids: string[]; fix: boolean };
  resume: object;
  /** 리드와, 이 일이 따로 돌리는 태스크를 모두 멈춘다. */
  stop: object;
}

/** remarked: 결과에 단 말을 할 말 뒤에 붙인다. */
export function talkFeature<Remark>({ here, leads, send, reply, open, list }: App<TalkOutput>, { remarked }: { remarked: (lead: Lead, text: string, notes: Remark[]) => string }) {
  /** 태스크를 가리키는 말. 리드는 id로 찾고 사용자는 제목으로 안다. */
  function named(id: string) {
    const title = here.map?.nodes.find((n) => n.id === id)?.title;
    return title && title !== id ? `"${title}" (${id})` : `"${id}"`;
  }
  /** 단추로 시킨 말. 쓴 글이 없으므로 언제 전해지는지 알린다. */
  function ask(text: string) {
    const { lead } = here;
    if (!lead) return;
    const note = lead.state === "working" ? say("The lead will get this when its turn ends.") : say("Sent to the lead.");
    leads.say(lead.id, text).then(() => reply(true, note), (e: Error) => reply(false, say("Could not reach the lead: {why}", { why: e.message }))).then(list);
  }
  /** 못 했으면 그 까닭이 대화에 남는다. */
  const then = (done: Promise<unknown>) => void done.catch(() => {}).then(list);

  const actions: Actions<TalkCommands<Remark>> = {
    start: ({ project, makes, model, ...ask }) => {
      leads.start({ ...ask, project: project ?? undefined, model: model ?? undefined, ...(makes ? { makes } : {}) }).then(
        (lead) => { open(placeOfWork(lead)); send({ started: { ok: true, note: "" } }); return list(); },
        (e: Error) => send({ started: { ok: false, note: failure(e) } }),
      );
    },
    begin: () => { const { lead } = here; if (lead) then(leads.begin(lead.id)); },
    say: ({ text, files, notes, id }) => {
      const { lead } = here;
      if (lead) then(leads.say(lead.id, (id ? `${say("About the task {task}:", { task: named(id) })}\n\n` : "") + remarked(lead, text, notes), files));
    },
    join: ({ agent, text, files, taken }) => {
      if (!here.at.cwd || here.at.plan) return;
      const work = here.workAt(here.at);
      // 목록에 바로 앱의 일로 보이게, 띄우는 동안 한 번 읽고 띄운 뒤에 다시 읽는다.
      const done = leads.join(work, { agent, text, files, taken }).catch(() => {});
      void list().then(() => done).then(list);
    },
    mend: ({ ids, fix }) => ask(ids.map((id) => (fix ? say("The task {task} failed. Find out why, fix it, then run it again.", { task: named(id) }) : say("Run the task {task} again as it is.", { task: named(id) }))).join("\n")),
    resume: () => { const { lead } = here; if (lead) then(leads.wake(lead.id, GO_ON)); },
    stop: () => {
      const { lead } = here;
      if (!lead) return;
      const titles = (ids: string[]) => ids.map((id) => here.map?.nodes.find((n) => n.id === id)?.title ?? id).join(", ");
      leads.stop(lead.id).then(({ ended, left }) => {
        if (left.length) reply(false, say("Could not stop these tasks, so they may still be running: {tasks}", { tasks: titles(left.map(({ node }) => node)) }));
        else if (!ended) reply(false, say("Some of this work may still be running. Try stopping it again."));
      }, (e: Error) => reply(false, failure(e))).then(list);
    },
  };
  return { actions };
}
