/** 에이전트가 쓴 새 스킬(초안)이 어느 일의 것인가. 사용자가 읽고 저장하기 전까지는 그 일이 사용자를 기다린다. */
import { physical, projectRoot } from "@mshr/core";
import { listDrafts, placeOfWork, type Work } from "@mshr/project";

export const isDraftOf = (work: Work, draft: { from?: string | null }): boolean => draft.from === placeOfWork(work).graph;

/** 이 일들의 폴더에서, 다 쓴 초안이 있는 일의 id. */
export function draftedBy(works: Work[]): Set<string> {
  const roots = new Set([...new Set(works.flatMap((work) => work.folders))].map((folder) => physical(projectRoot(folder) ?? folder)));
  const ready = [...roots].flatMap(listDrafts).filter((draft) => !draft.problems.length);
  return new Set(works.filter((work) => ready.some((draft) => isDraftOf(work, draft))).map(({ id }) => id));
}
