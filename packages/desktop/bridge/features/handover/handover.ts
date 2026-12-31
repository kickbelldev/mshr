/** 따로 고친 것을 사용자의 폴더, 새 브랜치, 풀 리퀘스트로 넘긴다. 리드가 쉬고 있을 때만 한다. */
import { applyTrees, branchTrees, catchUp, type Taken, type Work, type WorkTree } from "@mshr/project";
import { baseAfter, keepTrees, readLead, saveLead } from "../../entities/lead/lead-file.js";
import type { Leads } from "../../entities/lead/leads.js";
import { clashing } from "../../entities/lead/prompts.js";
import type { Env } from "../../lib/env.js";
import { extend, propose, publish, type Proposal } from "./pull-requests.js";

export class Handover {
  constructor(private leads: Leads) {}

  /** 따로 고친 것을 사용자의 폴더에 넣는다. 겹치는 곳이 있으면 아무것도 쓰지 않고 그 파일들을 알린다. */
  apply(id: string): Promise<Taken> {
    return this.take(id, applyTrees);
  }

  /** 따로 고친 것을 새 브랜치에 넣는다. 사용자의 폴더는 그대로다. */
  branch(id: string, title: string): Promise<Taken & { branch: string }> {
    return this.take(id, (work, env) => branchTrees(work, title, env));
  }

  /** 풀 리퀘스트로 올리기 전에 보일 것. 아무것도 만들지 않는다. */
  propose(id: string, title: string, body: string): Promise<Proposal> {
    return this.leads.copies.resting(id, (work, env) => propose(work, title, body, env));
  }

  publish(id: string, ask: { title: string; body: string; draft: boolean }) {
    return this.leads.copies.resting(id, (work, env) => publish(work, ask, env, (trees) => keepTrees(id, trees)));
  }

  extend(id: string, message: string) {
    return this.leads.copies.resting(id, (work, env) => extend(work, message, env, (trees) => keepTrees(id, trees)));
  }

  /** 겹친 곳을 리드에게 풀라고 한다. 그새 겹치지 않게 됐으면 바로 넣고 그 결과를 준다. */
  async combine(id: string): Promise<Taken | undefined> {
    const { clashes } = await this.take(id, async (work, env) => {
      const caught = await catchUp(work, env);
      const record = readLead(id)!;
      saveLead({ ...record, base: baseAfter(record, record.base, caught.trees) });
      return caught;
    });
    if (!clashes.length) return this.apply(id);
    await this.leads.wake(id, clashing(clashes));
    return undefined;
  }

  private take<T extends { trees: WorkTree[] }>(id: string, how: (work: Work, env: Env) => Promise<T>): Promise<T> {
    return this.leads.copies.resting(id, async (work, env) => {
      const taken = await how(work, env);
      keepTrees(id, taken.trees);
      await this.leads.track(id);
      return taken;
    });
  }

}
