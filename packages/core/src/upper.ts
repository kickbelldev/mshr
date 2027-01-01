/**
 * 그래프 코어가 스스로 알지 못해 위층에 묻는 것. 코어는 그래프 하나를 끝까지 돌리는 일만 하고,
 * 여러 일에 걸쳐 남는 것(프로젝트, 작업, 스킬의 자리, 함께 쓰는 폴더)은 @mshr/project가 맡는다.
 * 의존은 @mshr/project → @mshr/core 한 방향이다. 코어는 이 물음에 누가 답하는지 모르고, 답하는 쪽이 없으면 저장소의 .mshr/에 있는 그래프만 안다.
 */

/** 저장소의 .mshr/ 밖에 기록을 두는 그래프의 자리. */
export interface GraphPlace {
  /** 기록의 폴더 */
  dir: string;
  /** 일하는 폴더. 그래프가 없어졌으면 null. */
  root(): string | null;
  /** 없어졌을 때 사용자에게 할 말 */
  missing: string;
}

/** 여러 일이 함께 쓰는 폴더. brief: 에이전트에게 처음에 알리는 말. */
export interface SharedFolder { dir: string; brief: string[] }

export interface UpperLayer {
  /** 이름이 .mshr/ 밖의 그래프를 가리키면 그 자리. 아니면 undefined. */
  placeOf(graph: string): GraphPlace | undefined;
  /** root에서 일하는 .mshr/ 밖의 그래프 이름들. */
  graphsAt(root: string): string[];
  /** 그래프가 쓰는 스킬의 폴더. 폴더가 같아도 그래프에 따라 찾는 자리가 다를 수 있다. */
  skillDir(user: { root: string; graph: string | undefined }, name: string): string | undefined;
  /** msh가 에이전트를 따로 띄우면 안 되는 그래프면 그 까닭. */
  hostOnly(user: { root: string; graph: string | undefined }): string | undefined;
  /** 그래프의 에이전트들이 다른 일과 함께 쓰는 폴더. 내용이 바뀌어도 끝난 노드를 다시 돌리지 않는다(캐시 키에 넣지 않는다). */
  shared(user: { root: string; graph: string | undefined }): SharedFolder | undefined;
  /** 연결된 도구를 써도 되는지 사용자에게 물어 두고 답을 기다리는 에이전트들. node: msh가 띄운 에이전트면 그 노드. */
  askingToUse(user: { root: string; graph: string | undefined }): { tool: string; node?: string }[];
}

const none: UpperLayer = { placeOf: () => undefined, graphsAt: () => [], skillDir: () => undefined, hostOnly: () => undefined, shared: () => undefined, askingToUse: () => [] };

export let upper = none;

/** @mshr/project가 불릴 때 한 번 부른다. 답하지 않는 물음은 없는 것으로 본다. */
export function setUpperLayer(layer: Partial<UpperLayer>): void {
  upper = { ...none, ...layer };
}
