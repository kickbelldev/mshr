/** 태스크가 지금 하고 있는 일: 고른 태스크는 자세히, 도는 태스크는 카드에 한 줄로. */
import type { MapNode } from "@mshr/core";
import { phaseIn } from "../../../../ui/app/format.js";
import type { App } from "../../app.js";
import { doingNow, taskOf, type TaskNow } from "./task.js";

export type TaskOutput =
  /** 고른 태스크가 하고 있는 일. 고르지 않았으면 null. */
  | { task: TaskNow | null }
  /** 도는 태스크마다 지금 하는 일 한 줄. 아직 모르는 태스크는 없다. */
  | { doing: Record<string, string> };

/** picked: 고른 태스크. codeOf: 이 절대 경로가 코드 탭에서는 무엇인가. */
export function taskFeature({ here, sendNew }: App<TaskOutput>, { picked, codeOf }: { picked: () => MapNode | undefined; codeOf: (at: string) => string | undefined }) {
  return {
    /** 에이전트의 기록을 다시 읽어, 바뀌었으면 보낸다. */
    tell() {
      const { viewed, map, records } = here;
      const node = picked();
      const task = viewed && node ? taskOf(node, { ...records.of(node, viewed), codeOf }) : null;
      const doing = Object.fromEntries((viewed && !viewed.past ? map!.nodes : []).filter((n) => phaseIn(n) === "working").flatMap((n) => {
        const line = doingNow(n, records.of(n, viewed!));
        return line ? [[n.id, line]] : [];
      }));
      sendNew({ task });
      sendNew({ doing });
    },
  };
}
