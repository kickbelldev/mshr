/**
 * 따로 고친 일이 끝났을 때, 사용자가 누르지 않아도 작업 폴더에 반영할지. 반영하는 일은 requests.ts의 apply가 한다.
 * 확인을 받을지는 설정이 정하고, 바로 반영하기로 했어도 다 잘 끝난 일만 반영한다.
 */
import type { Taken } from "@mshr/project";
import type { RunItem } from "../../ui/src/contract.js";
import { whereIs, type Lead, type Requests } from "./requests.js";
import { haltOf } from "./works.js";

/** 다 잘 끝났고 아직 반영하지 않은 것이 있는가. 계획이 없는 일은 잘 끝났는지 알 수 없고, 브랜치나 풀 리퀘스트로 꺼낸 일은 사용자가 고른 길을 따른다. */
export function isApplicable(lead: Lead, run: RunItem | undefined, draft?: string): boolean {
  return lead.state === "done" && run?.state === "done" && !haltOf(lead, run, draft)
    && !lead.trees?.some(({ branch }) => branch) && whereIs(lead)?.at === "copy";
}

/** confirm: 사용자가 확인한 뒤 반영하기로 했다. 아니고 다 잘 끝났으면 반영한다. 하지 않았으면 undefined. 겹치는 곳이 있으면 아무것도 쓰지 않는다. */
export async function applyDone(requests: Pick<Requests, "apply">, lead: Lead, run: RunItem | undefined, { confirm, draft }: { confirm: boolean; draft?: string }): Promise<Taken | undefined> {
  return !confirm && isApplicable(lead, run, draft) ? requests.apply(lead.id) : undefined;
}

/** 반영하려 했더니 사용자도 고친 파일이 있던 일. 리드가 다시 돌면 지난 말이다. */
export class Clashes {
  private files = new Map<string, string[]>();
  of(lead: Lead): string[] | undefined {
    if (lead.state === "working") this.files.delete(lead.id);
    return this.files.get(lead.id);
  }
  note(id: string, taken: Pick<Taken, "clashes"> | undefined): boolean {
    if (!taken?.clashes.length) return this.files.delete(id), false;
    this.files.set(id, taken.clashes);
    return true;
  }
}
