/** 이 일로 올린 풀 리퀘스트. 올리는 일은 features/handover가 한다. */
import type { WorkTree } from "@mshr/project";

export const labelOf = (url: string) => `#${url.split("/").at(-1)}`;
export const pullsOf = (trees: WorkTree[] = []): { label: string; url: string }[] => trees.flatMap(({ pull }) => (pull ? [{ label: labelOf(pull.url), url: pull.url }] : []));

/** 브랜치는 만들었는데 아직 올리지 않았다. */
export const waits = ({ branch, pull }: WorkTree) => !!branch && branch.name !== pull?.branch;
