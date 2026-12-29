/**
 * 지도에 그릴 칸을 정한다. 같은 곳에서 갈라져 같은 곳으로 모이는 같은 모양의 갈래(each로 펼친 작업 등)는
 * 표 한 칸으로 묶는다: 행은 갈래, 열은 갈래 안의 순서. 작업은 숨기지 않고 표의 칸으로 남는다.
 *
 * 묶는 근거는 그래프 모양뿐이다. 갈래마다 순서별 종류와 바깥 의존이 모두 같아야 한다. 그래서
 * - 묶어도 의존 관계가 사라지지 않는다 (모든 갈래가 같은 간선을 가진다),
 * - 한 갈래만 달라지면(중간에 고치는 작업이 끼는 등) 그 갈래는 표에서 나와 따로 보인다,
 * - 묶은 칸 사이에 사이클이 생기지 않는다 (생긴다면 원래 그래프에도 있다).
 */
import type { MapNode } from "@mshr/core";

type Shape = Pick<MapNode, "id" | "kind" | "needs">;

export interface Unit<T extends Shape = MapNode> {
  /** 칸의 이름. 묶음은 첫 갈래의 첫 작업 id를 쓴다. */
  id: string;
  /** 갈래마다 한 줄, 줄 안은 의존 순서. 묶이지 않은 작업은 1×1. */
  rows: T[][];
  /** 이 칸이 기다리는 다른 칸 */
  needs: string[];
}

/** 이보다 적은 갈래는 따로 그려도 읽힌다. 한 단계짜리 에이전트·승인 작업은 서로 다른 일인 경우가 많아 더 많을 때만 묶는다. */
const MIN_BRANCHES = 3;
const MIN_SINGLES = 4;
const enough = (rows: Shape[][]) => rows.length >= (rows[0]!.length > 1 || rows[0]![0]!.kind === "run" ? MIN_BRANCHES : MIN_SINGLES);

export function unitsOf<T extends Shape>(nodes: T[]): Unit<T>[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const needs = new Map(nodes.map((n) => [n.id, [...new Set(n.needs)].filter((id) => byId.has(id) && id !== n.id)]));
  const children = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const [id, deps] of needs) for (const dep of deps) children.get(dep)!.push(id);

  // 갈래: 앞 작업의 결과를 한 작업만 받고, 그 작업에 그런 앞 작업이 하나뿐이면 이어 붙인다.
  const only = (id: string) => children.get(id)!.length === 1;
  const before = (id: string) => {
    const own = needs.get(id)!.filter(only);
    return own.length === 1 ? own[0] : undefined;
  };
  const chains = new Map<string, T[]>();
  for (const n of nodes) {
    if (before(n.id) !== undefined) continue;
    const chain = [n];
    const seen = new Set([n.id]);
    for (let id = n.id; only(id);) {
      const next = children.get(id)![0]!;
      if (before(next) !== id || seen.has(next)) break;
      seen.add(next);
      chain.push(byId.get(next)!);
      id = next;
    }
    chains.set(n.id, chain);
  }

  const alike = new Map<string, T[][]>();
  for (const chain of chains.values()) {
    const steps = chain.map((n, i) => [n.kind, needs.get(n.id)!.filter((id) => id !== chain[i - 1]?.id).sort()]);
    const key = JSON.stringify([steps, [...children.get(chain.at(-1)!.id)!].sort()]);
    const same = alike.get(key);
    if (same) same.push(chain);
    else alike.set(key, [chain]);
  }

  const unitOf = new Map<string, Unit<T>>();
  const place = (rows: T[][]) => {
    const unit: Unit<T> = { id: rows[0]![0]!.id, rows, needs: [] };
    for (const row of rows) for (const n of row) unitOf.set(n.id, unit);
  };
  for (const rows of alike.values()) {
    if (enough(rows)) place(rows);
  }
  for (const n of nodes) if (!unitOf.has(n.id)) place([[n]]);

  const units = [...new Set(nodes.map((n) => unitOf.get(n.id)!))];
  for (const unit of units) {
    const outside = unit.rows.flat().flatMap((n) => needs.get(n.id)!.map((id) => unitOf.get(id)!.id));
    unit.needs = [...new Set(outside)].filter((id) => id !== unit.id);
  }
  return units;
}

export interface Labels {
  rows: string[];
  columns: string[];
}

const split = (words: string[][]) => {
  const shortest = Math.min(...words.map((w) => w.length));
  let head = 0;
  while (head < shortest && words.every((w) => w[head] === words[0]![head])) head++;
  let tail = 0;
  while (tail < shortest - head && words.every((w) => w.at(-1 - tail) === words[0]!.at(-1 - tail))) tail++;
  return { head, tail };
};
const trim = (words: string[]) => words.join(" ").replace(/^[·:\-–—\s]+|[·:\-–—\s]+$/g, "");

/**
 * 표의 행과 열 이름: 한 열의 이름들에서 공통인 말이 열, 다른 말이 행이다 ("인증 테스트", "결제 테스트" → 열 "테스트", 행 "인증"·"결제").
 * 모든 열에서 같은 행 이름이 나올 때만 쓴다. 제목으로 안 되면 id로 해 보고, 둘 다 안 되면 없다 (칸마다 제목을 적는다).
 */
export function labelsOf(rows: Pick<MapNode, "id" | "title">[][]): Labels | undefined {
  const attempt = (words: (n: Pick<MapNode, "id" | "title">) => string[]): Labels | undefined => {
    const columns: string[] = [];
    let names: string[] | undefined;
    for (let c = 0; c < rows[0]!.length; c++) {
      const cells = rows.map((row) => words(row[c]!));
      const { head, tail } = split(cells);
      const first = cells[0]!;
      const column = trim([...first.slice(0, head), ...first.slice(first.length - tail)]);
      const own = cells.map((w) => trim(w.slice(head, w.length - tail)));
      if (!column || own.some((name) => !name) || new Set(own).size < own.length) return;
      if (names && own.some((name, i) => name !== names![i])) return;
      names = own;
      columns.push(column);
    }
    return { rows: names!, columns };
  };
  return attempt((n) => (n.title ?? n.id).split(/\s+/)) ?? attempt((n) => n.id.split(/[-_]+/));
}
