/** 일을 맡기고, 그 일의 리드와 말한다. */
import { rerunImpact } from "@mshr/core";
import { placeOfWork } from "@mshr/project";
import type { Apart } from "@mshr/settings";
import { failure, type Actions, type App, type Replied } from "../../app.js";
import type { AgentName } from "../../entities/agent/agents.js";
import type { Lead } from "../../entities/lead/leads.js";
import { GO_ON } from "../../entities/lead/prompts.js";
import { say } from "../../lib/words.js";
import { weighed, type Weighed } from "./rerun.js";

export type TalkOutput<Row> = { started: { ok: boolean; note: string } } | { weighed: Weighed<Row> } | Replied;
export interface TalkCommands<Remark> {
  /** apart: 내 폴더를 그대로 두고 worktree에서 고칠지. auto면 에이전트가 정한다. limit: 비용 상한 (달러). */
  start: { project: string | null; folders: string[]; agent: AgentName; model: string | null; text: string; files: string[]; apart: Apart; review: boolean; skills: string[]; web: boolean; limit: number | null; makes: "skill" | null };
  /** 계획대로 시작하라고 한다. */
  begin: object;
  /** 리드에게 하는 말. notes: 결과의 여러 곳에 단 말. id: 이 태스크에 대한 말이다. */
  say: { text: string; files: string[]; notes: Remark[]; id: string | null };
  /** 앱 밖에서 하던 일을 이어서 시킨다. taken: 먼저 하던 에이전트의 몫까지 가져온다. */
  join: { agent: AgentName; text: string; files: string[]; taken: boolean };
  /** 실패한 태스크를 리드에게 고치라고 한다. */
  mend: { ids: string[] };
  /** 끝난 태스크를 그대로 다시 돌린다. 다른 태스크도 달라지면 sure가 아닐 때는 돌리지 않고, 무엇이 달라지는지 보낸다. */
  again: { ids: string[]; sure: boolean };
  /** 이 태스크만 멈춘다. 나머지는 계속 돈다. */
  halt: { id: string };
  resume: object;
  /** 닿은 비용 상한을 올리고(null이면 없애고) 이어서 하게 한다. */
  raise: { limit: number | null };
  /** 리드와, 이 일이 따로 돌리는 태스크를 모두 멈춘다. */
  stop: object;
}

/** remarked: 결과에 단 말을 할 말 뒤에 붙인다. rows: 이 태스크들을 지도에서와 같게 그릴 줄. */
export function talkFeature<Remark, Row extends { title: string }>({ here, leads, send, reply, open, list }: App<TalkOutput<Row>>, { remarked, rows }: { remarked: (lead: Lead, text: string, notes: Remark[]) => string; rows: (ids: string[]) => Row[] }) {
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
    start: ({ project, makes, model, limit, ...ask }) => {
      leads.start({ ...ask, project: project ?? undefined, model: model ?? undefined, limit: limit ?? undefined, ...(makes ? { makes } : {}) }).then(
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
    mend: ({ ids }) => ask(ids.map((id) => say("The task {task} failed. Find out why, fix it, then run it again.", { task: named(id) })).join("\n")),
    again: ({ ids, sure }) => {
      const { lead, viewed } = here;
      if (!lead) return;
      const failed = (e: unknown) => reply(false, say("Could not run this again: {why}", { why: (e as Error).message }));
      if (!sure && viewed) {
        try {
          const ask = weighed(ids, rerunImpact(viewed.store.events(), ids), rows);
          if (ask) return send({ weighed: ask });
        } catch (e) {
          return failed(e);
        }
      }
      leads.rerun(lead.id, ids).catch(failed).then(list);
    },
    halt: ({ id }) => {
      const { lead } = here;
      if (!lead) return;
      leads.stopTask(lead.id, id).then(({ ended, handed }) => {
        if (!ended) reply(false, say("Could not stop these tasks, so they may still be running: {tasks}", { tasks: here.map?.nodes.find((n) => n.id === id)?.title ?? id }));
        else if (handed) reply(true, say("Stopped. Its agent may go on for a moment, until the lead ends it."));
      }, () => reply(false, say("This task had already ended."))).then(list);
    },
    resume: () => { const { lead } = here; if (lead) then(leads.wake(lead.id, GO_ON)); },
    raise: ({ limit }) => { const { lead } = here; if (lead) then(leads.raise(lead.id, limit ?? undefined)); },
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
