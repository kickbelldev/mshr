/** 일을 부르는 이름. */
import type { Work } from "@mshr/project";

/** 제목이 없으면 맡긴 말의 첫 줄로 부른다. */
export const titleOf = (text = "") => text.trim().split("\n")[0]!;

/** 사용자가 지은 이름, 계획의 제목, 맡긴 말의 첫 줄. 옮기기만 한 지도의 작업에는 맡긴 글이 없어 비어 있을 수 있다. */
export const nameOf = (work: Pick<Work, "title" | "text"> | undefined, planned: string | null | undefined): string => work?.title || planned || titleOf(work?.text);
