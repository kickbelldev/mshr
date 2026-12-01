/** 전역 옵션(-g/--graph 이름)을 건너뛴 첫 인자: 명령 이름. CLI와 MCP 서버가 같은 방식으로 판별한다. */
export function commandOf(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-g" || a === "--graph") i++;
    else if (a.startsWith("--graph=")) continue;
    else if (a === "--json") continue;
    else return a;
  }
  return undefined;
}

/** 보기만 하는 명령. 화면(사이드바, 패널)이 자동 갱신으로 부르므로 최근 프로젝트 기록을 바꾸지 않는다. */
export const READ_ONLY = new Set(["status", "map", "graph", "show", "why", "skill", "help", "--help", "-h", "--version", "-v", "version"]);
