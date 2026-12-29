/**
 * 그래프의 단계: 뿌리에서 가장 먼 거리. 같은 단계의 작업은 함께 돌 수 있다.
 * 지도의 배치(packages/ui/app/layout.ts)와 작업 목록의 단계 막대(runs.ts)가 같은 단계를 쓴다.
 *
 * 이 파일은 아무것도 import하지 않는다: 지도 화면은 브라우저 번들(@mshr/core/layers)로 같은 코드를 쓴다.
 */
interface Dependent {
  id: string;
  needs: readonly string[];
}

/** needs는 겹친 것, 자기 자신, 여기 없는 노드를 뺀 것이다. */
export function dependencies(nodes: readonly Dependent[]): { layerOf: Map<string, number>; needs: Map<string, string[]> } {
  const ids = new Set(nodes.map((n) => n.id));
  const needs = new Map(nodes.map((n) => [n.id, [...new Set(n.needs)].filter((d) => ids.has(d) && d !== n.id)]));
  const layerOf = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // 사이클 방어 (그래프 검증이 막지만)
    visiting.add(id);
    const v = Math.max(-1, ...(needs.get(id) ?? []).map(depth)) + 1;
    visiting.delete(id);
    layerOf.set(id, v);
    return v;
  };
  nodes.forEach((n) => depth(n.id));
  return { layerOf, needs };
}

/** 단계마다 그 안의 노드들. 노드는 받은 순서를 지킨다. */
export function layersOf<T extends Dependent>(nodes: readonly T[]): T[][] {
  const { layerOf } = dependencies(nodes);
  const layers: T[][] = [];
  for (const n of nodes) (layers[layerOf.get(n.id)!] ??= []).push(n);
  return layers;
}
