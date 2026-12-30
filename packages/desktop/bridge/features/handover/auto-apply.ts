/**
 * 따로 고친 일이 끝났을 때, 사용자가 누르지 않아도 작업 폴더에 반영할지. 반영하는 일은 handover.ts의 apply가 한다.
 * 창이 없어도 백본이 한다. 확인을 받을지는 설정이 정하고, 바로 반영하기로 했어도 다 잘 끝난 일만 반영한다.
 */
import { physical, projectRoot } from "@mshr/core";
import { listDrafts, placeOfWork, readWork, type Project, type Taken } from "@mshr/project";
import type { RunItem } from "../../../../ui/src/contract.js";
import { failure } from "../../app.js";
import type { Backbone } from "../../backbone.js";
import type { Lead } from "../../entities/lead/leads.js";
import { haltOf, whereIs } from "../../entities/work/state.js";
import { homeOf } from "../../entities/work/place.js";
import { say } from "../../lib/words.js";
import { Handover } from "./handover.js";

/** 다 잘 끝났고 아직 반영하지 않은 것이 있는가. 계획이 없는 일은 잘 끝났는지 알 수 없고, 브랜치나 풀 리퀘스트로 꺼낸 일은 사용자가 고른 길을 따른다. */
export function isApplicable(lead: Lead, run: RunItem | undefined, draft?: string): boolean {
  return lead.state === "done" && run?.state === "done" && !haltOf(lead, run, draft)
    && !lead.trees?.some(({ branch }) => branch) && whereIs(lead)?.at === "copy";
}

/** confirm: 사용자가 확인한 뒤 반영하기로 했다. 아니고 다 잘 끝났으면 반영한다. 하지 않았으면 undefined. 겹치는 곳이 있으면 아무것도 쓰지 않는다. */
export async function applyDone(handover: Pick<Handover, "apply">, lead: Lead, run: RunItem | undefined, { confirm, draft }: { confirm: boolean; draft?: string }): Promise<Taken | undefined> {
  return !confirm && isApplicable(lead, run, draft) ? handover.apply(lead.id) : undefined;
}

/** 화면에서 부르는 파일의 수. */
export const filesOf = (n: number) => n === 1 ? say("{n} file", { n }) : say("{n} files", { n });

/** 이 일이 쓰고 사용자가 아직 읽지 않은 스킬. */
const draftFrom = (lead: Lead) => lead.folders.flatMap((folder) => listDrafts(physical(projectRoot(folder) ?? folder))).find(({ from, problems }) => from === placeOfWork(lead).graph && !problems.length)?.name;

/**
 * 방금 끝난 일을, 설정에 따라 바로 반영한다. 반영하지 못했으면 사용자가 누를 때처럼 남는다.
 * confirms: 이 프로젝트의 일은 사용자가 확인한 뒤 반영하는가. 그 일을 보고 있는 창에 할 말이 있으면 돌려준다.
 */
export async function applyFinished(backbone: Backbone, id: string, confirms: (project: Project | undefined) => boolean): Promise<{ ok: boolean; note: string } | undefined> {
  const work = readWork(id);
  const [lead] = work ? backbone.crew.list([work]) : [];
  if (!lead) return undefined;
  try {
    const confirm = confirms(homeOf(placeOfWork(lead), backbone.works, backbone.projects));
    const taken = await applyDone(new Handover(backbone.crew), lead, backbone.runOf(lead), { confirm, draft: draftFrom(lead) });
    if (taken && !backbone.clashes.note(id, taken) && taken.files.length) return { ok: true, note: say("Applied {files} to your folder.", { files: filesOf(taken.files.length) }) };
  } catch (e) {
    return { ok: false, note: failure(e) };
  }
  return undefined;
}
