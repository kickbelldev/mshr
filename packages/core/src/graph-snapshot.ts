import { join } from "node:path";
import { replaceFile } from "./atomic-file.js";
import type { GraphSpec } from "./types.js";

/** 이벤트 기록이 끝난 뒤 조회용 사본만 갱신한다. 실패해도 이미 기록한 변경을 다시 요청하게 만들지 않는다. */
export function refreshSnapshot(dir: string, graph: GraphSpec): void {
  try {
    replaceFile(join(dir, "graph.json"), JSON.stringify(graph, null, 2) + "\n");
  } catch (err) {
    process.emitWarning(`graph change recorded, but graph.json could not be refreshed: ${(err as Error).message}`, {
      code: "MSHR_SNAPSHOT",
    });
  }
}
