/**
 * 앱에서 맡긴 일이 지금 어떤 상태인가. 지도(core)는 태스크만 알고 리드의 기록은 리드만 안다. 둘을 합쳐 판단하는 규칙은 모두 여기에 있다.
 * 목록, 지도 화면, 바로 반영이 같은 규칙으로 말한다.
 */
import type { MapNode } from "@mshr/core";
import { isInside } from "@mshr/project";
import { phaseIn } from "../../../../ui/app/format.js";
import type { RunItem } from "../../../../ui/src/contract.js";
import type { Lead } from "../lead/leads.js";
import type { Trees } from "./folders.js";

/**
 * 일이 지금 어떤 상태인가. 지도는 태스크만 보므로, 다 끝났거나 실패한 뒤에 리드가 다시 일하고 있으면 도는 것이다.
 * 사용자의 답을 기다리는 것은 리드가 돌고 있어도 그대로다.
 */
export const stateOf = (run: RunItem, lead: Lead | undefined): RunItem["state"] => (lead?.state === "working" && run.state !== "user" ? "working" : run.state);

/** 리드도 작업도 멈춰 폴더를 더 고치지 않는다. 사용자가 답하면 이어서 도는 일은 아직 끝나지 않았다. */
export const isOver = (lead: Lead, run: RunItem | undefined): boolean => lead.state !== "working" && !["working", "user"].includes(run?.state ?? "");

/**
 * 리드가 태스크를 쥔 채 할 말을 마쳤다. 리드의 서브에이전트도 리드보다 오래 돌지 않으므로 이어 하는 이가 없다.
 * 앱 밖에서 하던 일(left)은 거기 있는 에이전트가 쥐고 있을 수 있다.
 */
const letGo = (lead: Lead, run: RunItem | undefined): boolean => lead.state === "done" && lead.joined !== "left" && run?.state === "working" && !!run.handsOnly;

/** 에이전트나 명령이 아직 돌고 있다. 리드가 할 말을 마치지 못하고 죽었으면 맡아 둔 태스크도 함께 멈췄다. */
export const isBusy = (lead: Lead, run: RunItem | undefined): boolean => lead.state === "working" || (lead.state === "done" && !letGo(lead, run) && !!run?.stages.flat().includes("working"));

/** 멈출 것이 있는가. 리드가 쉬거나 죽었어도 msh가 띄운 태스크(running)는 따로 돈다. 맡아 둔 태스크(claimed)는 리드와 함께 멈췄다. */
export const isStoppable = (lead: Pick<Lead, "state">, nodes: Pick<MapNode, "status">[]): boolean => lead.state === "working" || nodes.some(({ status }) => status === "running");

/**
 * 사용자가 손을 써야 하는가. tool 말고는 리드가 쉬고 있을 때만이다.
 * tool: 에이전트가 연결된 도구를 쓰려고 답을 기다린다. 나머지는 계속 돌 수 있다.
 * review: 계획을 세우고 사용자가 시작하라고 하기를 기다린다. stalled: 할 일이 남았는데 리드가 멈췄다.
 * draft: 새 스킬을 써 두고 사용자가 읽기를 기다린다. capped: 비용 상한에 닿아, 올려야 더 할 수 있다.
 * 사용자의 답을 기다리거나, 리드가 할 말을 마친 뒤 명령 작업이 도는 동안 쉬는 것은 정상이다.
 * 리드가 중간에 죽었으면 맡아 둔 작업도 함께 멈췄으므로 도는 것으로 적혀 있어도 멈춘 것이다. 사용자가 멈춘 일(stopped)도 이어서 하라고 할 때까지 멈춰 있다.
 */
export type Halt = "tool" | "review" | "draft" | "capped" | "stalled";
export function haltOf(lead: Lead, run?: RunItem, draft?: string): Halt | undefined {
  if (lead.asking) return "tool";
  if (lead.state === "working") return undefined;
  // 할 일을 다 했으면 상한에 닿았어도 끝난 것이다. 사용자가 더 시키면 그때 알린다. 물음의 답도 먼저 받는다.
  if (lead.capped && run?.state !== "user" && (lead.capped.waits || lead.state !== "done" || (run && run.state !== "done"))) return "capped";
  if (draft) return "draft";
  if (!run) return lead.state === "stopped" ? "stalled" : undefined;
  if (lead.review && lead.state === "done" && untouched(run)) return "review";
  return run.state === "waiting" || run.state === "stopped" || (run.state === "working" && lead.state !== "done") || letGo(lead, run) ? "stalled" : undefined;
}
const untouched = (run: RunItem) => run.stages.flat().every((phase) => phase !== "working" && phase !== "done" && phase !== "failed");

/** 리드가 쉬고 있는데(마쳤거나 도중에 멈췄거나) 꼭 필요한 태스크가 실패한 채면, 다음은 그것을 고치는 것이다. */
export const brokenIn = (nodes: MapNode[], lead: Pick<Lead, "state">, run: RunItem["state"] | undefined): MapNode[] => ((lead.state === "done" || lead.state === "stopped") && run === "failed" ? nodes.filter((n) => phaseIn(n) === "failed" && !n.optional) : []);

/** 따로 고친 것이 지금 어디에 있는가. copy: 아직 어디에도 넣지 않은 것이 있다. 따로 고치지 않거나 바뀐 것이 없으면 undefined. */
export type Whereabouts = { at: "copy" | "folder" } | { at: "branch"; name: string };
export function whereIs({ trees = [], end }: Pick<Lead, "trees" | "end">, now: Trees | undefined = end): Whereabouts | undefined {
  const left = trees.some(({ path, synced, branch, gone }) => !gone && Object.entries(now ?? {}).some(([place, tree]) => isInside(place, path) && tree !== synced && tree !== branch?.tree));
  const branch = trees.find((tree) => tree.branch)?.branch;
  return left ? { at: "copy" } : branch ? { at: "branch", name: branch.name } : trees.some((tree) => tree.at) ? { at: "folder" } : undefined;
}
