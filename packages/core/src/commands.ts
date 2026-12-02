/** 이름 있는 그래프의 상태는 .mshr/graphs/<name>/ 에 따로 둔다 (MSHR_GRAPH 또는 msh -g). */
export function graphName(): string | undefined {
  const g = process.env.MSHR_GRAPH;
  return g && g !== "main" ? g : undefined;
}

/** 안내 명령을 만들 때만 그래프를 붙인다. 인자와 사용자 텍스트는 그대로 둔다. */
export function mshCommand(args = "", graph = graphName()): string {
  const prefix = graph ? `msh -g ${graph}` : "msh";
  return args ? `${prefix} ${args}` : prefix;
}
