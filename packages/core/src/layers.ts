/**
 * 그래프의 단계: 뿌리에서 가장 먼 거리에서 시작해, 결과를 쓰는 작업 가까이로 옮긴 자리. 같은 단계의 작업은 함께 돌 수 있다.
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
  shorten(layerOf, needs);
  return { layerOf, needs };
}

/**
 * 일찍 끝나도 결과는 한참 뒤에 쓰이는 작업을 쓰는 쪽 가까이로 내린다. 가장 긴 경로만 따르면 이런 작업이 위에 남아,
 * 긴 선이 사이의 층을 모두 지나간다. 한 작업과 그 바로 뒤에 붙은 작업들을 함께 한 층 내렸을 때
 * 짧아지는 선이 길어지는 선보다 많으면 내린다. 전체 층 수는 늘지 않고, 같으면 이른 자리에 둔다.
 */
function shorten(layerOf: Map<string, number>, needs: Map<string, string[]>): void {
  const users = new Map<string, string[]>([...needs.keys()].map((id) => [id, []]));
  for (const [id, deps] of needs) for (const dep of deps) users.get(dep)!.push(id);
  const last = Math.max(...layerOf.values());
  /** 함께 내려야 하는 작업들. 마지막 층에 걸리면 없다. */
  const pushed = (id: string): Set<string> | undefined => {
    const group = new Set([id]);
    for (const it of group) {
      const layer = layerOf.get(it)!;
      if (layer === last) return;
      for (const user of users.get(it)!) if (layerOf.get(user) === layer + 1) group.add(user);
    }
    return group;
  };
  // 뒤쪽부터 본다: 쓰는 쪽이 먼저 자리를 잡아야 앞 작업이 따라 내려간다. 옮길 때마다 선의 길이 합이 줄어 반드시 끝난다.
  const order = [...needs.keys()].sort((a, b) => layerOf.get(b)! - layerOf.get(a)!);
  for (let moved = true; moved;) {
    moved = false;
    for (const id of order) {
      for (let group = pushed(id); group; group = pushed(id)) {
        let gain = 0;
        for (const it of group) {
          for (const user of users.get(it)!) if (!group.has(user)) gain++;
          for (const dep of needs.get(it)!) if (!group.has(dep)) gain--;
        }
        if (gain <= 0) break;
        for (const it of group) layerOf.set(it, layerOf.get(it)! + 1);
        moved = true;
      }
    }
  }
}

/** 단계마다 그 안의 노드들. 노드는 받은 순서를 지킨다. */
export function layersOf<T extends Dependent>(nodes: readonly T[]): T[][] {
  const { layerOf } = dependencies(nodes);
  const layers: T[][] = [];
  for (const n of nodes) (layers[layerOf.get(n.id)!] ??= []).push(n);
  return layers;
}
