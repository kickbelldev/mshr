/** 때가 된 예약을 맡긴다. 창이 없어도 백본이 한다. 때를 셈하고 차례를 가져가는 것은 @mshr/project의 schedules.ts다. */
import { dueAt, endTurn, listSchedules, takeTurn, type Schedule } from "@mshr/project";
import type { Apart } from "@mshr/settings";
import { failure } from "../../app.js";
import type { Backbone } from "../../backbone.js";
import type { AgentName } from "../../entities/agent/agents.js";
import type { Lead } from "../../entities/lead/leads.js";
import { isBusy } from "../../entities/work/state.js";
import { titleOf } from "../../entities/work/title.js";
import { say } from "../../lib/words.js";

/** 맡길 때 함께 정하는 것 (Schedule의 how). */
export interface How { agent: AgentName; model?: string; apart: Apart; review: boolean; web: boolean; skills: string[]; limit?: number }

/** 알림의 이름 앞에 붙여 작업의 열쇠와 가린다 (src/features/schedules/mod.rs의 NOTICE). */
const NOTICE = "schedule/";

/** 지난번에 맡긴 일이 아직 돌고 있다. 사용자의 답을 기다리는 일은 다음 차례를 막지 않는다. */
export const isRunning = (backbone: Backbone, id: string): boolean => backbone.leads.some((lead) => lead.schedule === id && isBusy(lead, backbone.runOf(lead)));

export const start = ({ crew }: Backbone, { id, project, folders, text, files, how }: Schedule): Promise<Lead> =>
  crew.start({ ...(how as unknown as How), project, folders, text, files, schedule: id });

/** 앞으로 올 때가 있는가. 있으면 창이 없어도 백본이 기다린다. */
export const isWaiting = (): boolean => listSchedules().some((one) => dueAt(one) !== undefined);

export const isDue = (): boolean => listSchedules().some((one) => (dueAt(one) ?? Infinity) <= Date.now());

/** 때가 된 것을 모두 맡긴다. 지난번 일이 아직 돌고 있으면 끝날 때까지 미룬다. began: 맡겨 봤다. missed: 맡기지 못한 예약의 알림. 누르면 그 예약이 열린다. */
export async function startDue(backbone: Backbone): Promise<{ began: boolean; missed: { key: string; title: string; body: string }[] }> {
  let began = false;
  const missed: { key: string; title: string; body: string }[] = [];
  for (const { id } of listSchedules().filter((one) => (dueAt(one) ?? Infinity) <= Date.now() && !isRunning(backbone, one.id))) {
    const turn = takeTurn(id);
    if (!turn) continue;
    began = true;
    const at = Date.now();
    try {
      endTurn(id, { at, work: (await start(backbone, turn)).id });
    } catch (e) {
      const why = failure(e);
      endTurn(id, { at, why });
      missed.push({ key: NOTICE + id, title: `${titleOf(turn.text)} · ${say("Could not start")}`, body: why });
    }
  }
  return { began, missed };
}
