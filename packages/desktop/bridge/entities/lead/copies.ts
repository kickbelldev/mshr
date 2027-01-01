/**
 * 따로 고치기로 한 일의 worktree를 리드의 차례에 맞춰 돌본다: 다시 시작하기 전에 새로 맞추고, 다 넣고 오래된 것은 치운다.
 * worktree 하나를 어떻게 만들고 합치는지는 @mshr/project의 work-trees.ts가 안다. 여기서 정하는 것은 언제 해도 되는가다.
 */
import { appendFileSync, existsSync } from "node:fs";
import { dropWorktreeAsk, freshen, listWorks, makeTrees, placesOf, readWork, setupOf, tidyTrees, worktreeAsk, type Work } from "@mshr/project";
import type { Env } from "../../lib/env.js";
import { say } from "../../lib/words.js";
import type { Trees } from "../work/folders.js";
import { baseAfter, eventsOf, keepTrees, readLead, saveLead, type Record_ } from "./lead-file.js";
import { movedLine } from "./log.js";
import { setupLine } from "./setup.js";

export class Copies {
  /** 작업마다 worktree를 만지는 마지막 일. 넣는 중에 다시 시작하거나 두 번 넣지 않게 차례로 한다. */
  private turns = new Map<string, Promise<unknown>>();
  private working = 0;
  /** running: 리드가 돌고 있는가. */
  constructor(private env: Promise<Env>, private running: (record: Record_) => boolean) {}

  get busy(): boolean {
    return this.working > 0;
  }

  /** 에이전트가 쉬는 동안, 따로 고친 것을 다룬다. */
  resting<T>(id: string, how: (work: Work, env: Env) => Promise<T>): Promise<T> {
    return this.inTurn(id, async () => {
      const [work, record] = [readWork(id), readLead(id)];
      if (!work?.trees?.some((tree) => !tree.gone) || !record) throw new Error(say("Everything is already in your folder."));
      if (this.running(record)) throw new Error(say("The agents are working on this again. Try once they are done."));
      return how(work, await this.env);
    });
  }

  inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.turns.set(id, turn);
    this.working++;
    const over = () => void this.working--;
    turn.then(over, over);
    return turn;
  }

  /**
   * 다시 시작하기 전에: 치운 worktree는 다시 만들고, 넣지 않은 것이 없으면 사용자의 지금 코드에서 시작하게 한다.
   * 리드가 worktree로 옮겨 달라고 했으면 이때 처음 만들고 true를 준다.
   */
  renew(id: string): Promise<boolean> {
    return this.inTurn(id, async () => {
      const [record, env] = [readLead(id), await this.env];
      const ask = record && worktreeAsk(record);
      if (!record || !(record.trees || ask)) return false;
      // 아직 만들지 않았으면 치운 것과 같다.
      const lost = (record.trees ?? []).every(({ path, gone }) => gone || !existsSync(path));
      const trees = lost ? await makeTrees(id, record.folders, env) : await freshen(record, env);
      // 사용자의 폴더를 그대로 두기로 한 일이라, 만들지 못하면 거기서 하지 않고 멈춘다.
      if (!trees.length) throw new Error(say("{folder} is no longer a Git repository.", { folder: record.folders[0]! }));
      keepTrees(id, trees);
      const now = readLead(id)!;
      saveLead({ ...now, base: baseAfter(record, now.base, trees) });
      if (ask) {
        appendFileSync(eventsOf(id), movedLine(ask.why));
        dropWorktreeAsk(id);
      }
      if (lost) this.needSetup(now);
      return !!ask;
    });
  }

  /** worktree를 새로 만들었으면, 리드를 띄울 때 준비 명령부터 돌리게 적어 둔다. */
  needSetup(work: Work): void {
    if (setupOf(work).length) appendFileSync(eventsOf(work.id), setupLine({ state: "due" }));
  }

  /** 다 넣고 오래된 worktree를 치운다. 바뀐 코드는 원래 폴더의 것으로 계속 보인다. */
  async tidy(): Promise<void> {
    for (const { id, trees } of listWorks()) {
      if (trees?.length) await this.inTurn(id, async () => {
        const record = readLead(id);
        // 읽지 못하는 worktree는 무엇이 남았는지 알 수 없으므로 그대로 둔다.
        if (!record || this.running(record) || !await tidyTrees(record, await this.env).catch(() => false)) return;
        const back = (trees?: Trees) => trees && Object.fromEntries(placesOf(record).flatMap((place, i) => (trees[place] ? [[record.folders[i]!, trees[place]] as const] : [])));
        keepTrees(id, record.trees!.map((tree) => ({ ...tree, gone: true })));
        const now = readLead(id)!;
        saveLead({ ...now, base: back(now.base), end: back(now.end) });
      });
    }
  }

}
