import type { Taken } from "@mshr/project";
import type { Lead } from "../lead/leads.js";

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
