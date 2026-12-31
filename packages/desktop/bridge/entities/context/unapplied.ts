/**
 * worktree에서 고친 일이 컨텍스트에 적은 것과, 그 코드가 사용자의 폴더에 들어갔는지를 맞춰 적는다 (@mshr/project의 unapplied.ts).
 * 에이전트를 띄우기 전, 일이 쉬게 됐을 때, 반영했을 때, 작업을 지우기 전에 한다. 사용자가 앱 밖에서 넣은 것(풀 리퀘스트 등)도 그때 알게 된다.
 */
import { isApplied, noteApplied, noteChanges, notedWorks, openContext, readWork, tidyUnapplied, type Project, type Work } from "@mshr/project";
import type { Env } from "../../lib/env.js";
import { changesIn, type Span } from "./span.js";

/** works: 이 컴퓨터의 모든 작업과, 컨텍스트를 쓴 동안. */
export async function trackUnapplied(project: Project, works: (Work & { context?: Span })[], env: Env): Promise<void> {
  const noted = notedWorks(project);
  for (const work of works) {
    const { id, context: span, trees } = work;
    if (span?.project !== project.id || !trees?.some(({ gone }) => !gone)) continue;
    // 쉬는 일이 바꾼 것은 쉬게 됐을 때 적은 그대로다.
    if (span.end && noted.get(id)?.upTo === span.end) continue;
    noteChanges(project, work, await changesIn(span, env), span.end);
  }
  // 도는 일은 노트부터 쓰고 코드를 고칠 수 있으므로, 쉴 때까지는 들어간 것으로 보지 않는다.
  const running = new Set(works.filter(({ context }) => context?.project === project.id && !context.end).map(({ id }) => id));
  for (const [id, { waits }] of notedWorks(project)) {
    const work = waits && !running.has(id) ? readWork(id) : undefined;
    if (work && await isApplied(work, env).catch(() => false)) noteApplied(project, id);
  }
  tidyUnapplied(project, openContext(project));
}
