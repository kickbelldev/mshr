/** 따로 고친 것을 사용자에게 넘긴다: 작업 폴더에 반영하거나, 브랜치나 풀 리퀘스트로 꺼내거나, 그 폴더를 다른 앱에서 연다. */
import { placeOfWork, readWork, type Project, type Taken } from "@mshr/project";
import type { Actions, App, Replied } from "../../app.js";
import type { Lead } from "../../entities/lead/leads.js";
import { homeOf } from "../../entities/work/place.js";
import { titleOf } from "../../entities/work/title.js";
import { openIn } from "../../lib/openers.js";
import { say } from "../../lib/words.js";
import { applyDone } from "./auto-apply.js";
import { Handover } from "./handover.js";
import type { Proposal } from "./pull-requests.js";

export type HandoverOutput = { proposal: Proposal & { key: string } } | Replied;
export interface HandoverCommands {
  /** 따로 고친 것을 내 폴더에 넣거나(apply) 새 브랜치에 넣는다(branch). combine: 나도 고친 곳을 리드가 합치게 한다. extend: 올린 풀 리퀘스트에 더한다. */
  take: { how: "apply" | "branch" | "combine" | "extend" };
  /** 풀 리퀘스트로 올릴 내용을 보여 달라고 한다. 올리는 것은 publish다. */
  propose: object;
  publish: { key: string; title: string; body: string; draft: boolean };
  /** 고친 폴더를 이 앱(lib/openers.ts)에서 연다. */
  launch: { app: string };
}

const files = (n: number) => n === 1 ? say("{n} file", { n }) : say("{n} files", { n });

/** confirms: 이 프로젝트의 일은 사용자가 확인한 뒤 반영하는가. */
export function handoverFeature({ here, leads, env, send, reply, fail, list, compare, paint }: App<HandoverOutput>, { confirms }: { confirms: (project: Project | undefined) => boolean }) {
  const handover = new Handover(leads);

  /** 풀 리퀘스트를 올리거나 거기에 더하고, 어떻게 됐는지 알린다. 하다가 실패해도 올린 것까지는 남는다. */
  function pulled(key: string, done: Promise<{ pulls: { label: string }[] }>, note: (pulls: string) => string) {
    void done.then(({ pulls }) => reply(true, note(pulls.map(({ label }) => label).join(", ")), key), (e: unknown) => fail(e, key))
      .then(list).then(compare).then(paint);
  }
  /** 커밋의 제목은 사용자가 마지막으로 시킨 말이다. */
  const extend = (lead: Lead) => pulled("", handover.extend(lead.id, titleOf(lead.talk().filter(({ mine }) => mine).at(-1)?.text) || here.title(lead)), (pulls) => say("Added to pull request {pulls}.", { pulls }));

  /** 따로 고친 것을 넣고, 어떻게 됐는지 알린다. */
  async function take(lead: Lead, how: "apply" | "branch" | "combine") {
    try {
      const taken: (Taken & { branch?: string }) | undefined = await (how === "branch" ? handover.branch(lead.id, here.title(lead)) : handover[how](lead.id));
      const clashed = here.clashes.note(lead.id, how === "branch" ? undefined : taken);
      if (!taken) reply(true, say("Sent to the lead. You can apply the result when it is done."));
      else if (how === "branch") {
        if (taken.clashes.length) reply(false, say("{file} builds on changes you have not committed. Commit them first, or apply this to your folder instead.", { file: taken.clashes[0]! }));
        else reply(true, taken.files.length ? say("Made the branch {branch} with {files}.", { branch: taken.branch!, files: files(taken.files.length) }) : say("There is nothing new to put on a branch."));
      } else if (clashed) reply(true, "");
      else reply(true, taken.files.length ? say("Applied {files} to your folder.", { files: files(taken.files.length) }) : say("Your folder already has all of this."));
    } catch (e) {
      fail(e);
    }
    await list().then(compare);
    paint();
  }

  const actions: Actions<HandoverCommands> = {
    take: ({ how }) => { const { lead } = here; if (lead) void (how === "extend" ? extend(lead) : take(lead, how)); },
    propose: () => {
      const { lead } = here;
      if (lead) handover.propose(lead.id, here.title(lead), lead.said ?? "").then((proposal) => send({ proposal: { key: lead.id, ...proposal } }), fail);
    },
    publish: ({ key, title, body, draft }) => pulled("proposal", handover.publish(key, { title, body, draft }), (pulls) => say("Opened pull request {pulls}.", { pulls })),
    launch: ({ app }) => { env.then((given) => openIn(app, here.folders, given)).catch(fail); },
  };

  return {
    actions,
    /** 방금 끝난 일을, 설정에 따라 바로 반영한다. 반영하지 못했으면 사용자가 누를 때처럼 남는다. */
    async finished(id: string): Promise<void> {
      const work = readWork(id);
      const [lead] = work ? leads.list([work]) : [];
      if (!lead) return;
      const seen = () => here.lead?.id === id;
      try {
        const confirm = confirms(homeOf(placeOfWork(lead), here.works, here.projects));
        const taken = await applyDone(handover, lead, here.runOf(lead), { confirm, draft: here.draftOf(lead) });
        if (taken && !here.clashes.note(id, taken) && taken.files.length && seen()) reply(true, say("Applied {files} to your folder.", { files: files(taken.files.length) }));
      } catch (e) {
        if (seen()) fail(e);
      }
    },
  };
}
