import { NEXT_WAIT_MS } from "@mshr/core";
import { parseArgs } from "node:util";
import { UsageError } from "./input.js";

/** 서브에이전트가 답을 한 번에 기다리는 시간. 클라이언트 셸 도구의 기본 제한(보통 2분)보다 짧게 둔다. */
export const TALK_WAIT_SECONDS = 90;

/** msh의 옵션. CLI와 MCP 서버가 같은 정의로 인자를 읽는다. */
export const CLI_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  json: { type: "boolean" },
  foreground: { type: "boolean" },
  strict: { type: "boolean" },
  timeout: { type: "string" },
  summary: { type: "string" },
  output: { type: "string" },
  reason: { type: "string" },
  log: { type: "boolean" },
  run: { type: "string" },
  rerun: { type: "string" },
  agent: { type: "string" },
  approve: { type: "string" },
  ask: { type: "string" },
  answer: { type: "string" },
  context: { type: "string" },
  option: { type: "string", multiple: true },
  recommend: { type: "string" },
  needs: { type: "string" },
  inputs: { type: "string", multiple: true },
  outputs: { type: "string", multiple: true },
  "env-inputs": { type: "string", multiple: true },
  usd: { type: "string" },
  runs: { type: "string" },
  clear: { type: "boolean" },
  out: { type: "string" },
  open: { type: "boolean" },
  serve: { type: "boolean" },
  cwd: { type: "string" },
  fingerprint: { type: "string" },
  replace: { type: "boolean" },
  workflow: { type: "boolean" },
  runner: { type: "string" },
  note: { type: "string" },
  as: { type: "string" },
  team: { type: "string" },
  into: { type: "string" },
  role: { type: "string" },
  owns: { type: "string", multiple: true },
  lead: { type: "boolean" },
  wait: { type: "boolean" },
  review: { type: "string" },
  count: { type: "string", short: "n" },
  term: { type: "string" },
  group: { type: "string" },
  retries: { type: "string" },
  fixes: { type: "string", multiple: true },
  result: { type: "string" },
  "result-file": { type: "string" },
  file: { type: "string" },
  session: { type: "string" },
  plan: { type: "string" },
  claim: { type: "string" },
  later: { type: "boolean" },
  "hand-back": { type: "boolean" },
  "corrupt-worker": { type: "boolean" },
  takeover: { type: "boolean" },
  graph: { type: "string", short: "g" },
  dir: { type: "string", short: "C" },
  path: { type: "boolean" },
  all: { type: "boolean" },
  limit: { type: "string" },
  more: { type: "string" },
  next: { type: "boolean" },
  client: { type: "string" },
  provider: { type: "string" },
  subagent: { type: "string" },
  model: { type: "string" },
  web: { type: "boolean" },
  "max-age": { type: "string" },
  skills: { type: "string", multiple: true },
  keep: { type: "string" },
  to: { type: "string" },
  accept: { type: "string" },
  "dry-run": { type: "boolean" },
  kept: { type: "boolean" },
  days: { type: "string" },
} as const;

export const parseCli = (argv: string[]) => parseArgs({ args: argv, allowPositionals: true, options: CLI_OPTIONS });

/** --recommend가 가리키는 --option의 위치. 1부터 센 번호를 0부터로 바꾼다. */
export function recommendedIndex({ option, recommend }: Pick<ReturnType<typeof parseCli>["values"], "option" | "recommend">): number | undefined {
  if (recommend === undefined) return undefined;
  const n = Number(recommend);
  if (!(Number.isInteger(n) && n >= 1 && n <= (option?.length ?? 0))) throw new UsageError("--recommend takes the number of one of the --option values (1 is the first)");
  return n - 1;
}

/** 전역 옵션(-g 이름 등)을 건너뛴 첫 위치 인자: 명령 이름. */
export function commandOf(argv: string[]): string | undefined {
  try {
    return parseCli(argv).positionals[0];
  } catch {
    // 모르는 옵션이 있어도 명령은 찾는다 (CLI가 그 오류를 알린다).
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "-g" || a === "--graph" || a === "-C" || a === "--dir") i++;
      else if (!a.startsWith("-")) return a;
    }
    return undefined;
  }
}

/**
 * MCP 서버가 명령 하나를 얼마나 기다릴지 (ms, 0이면 끝날 때까지). 명령이 스스로 기다리는 시간보다 1분 넉넉하게.
 * run --foreground는 그래프가 끝날 때까지 돈다.
 */
export function waitBudgetMs(argv: string[]): number {
  let values: { timeout?: string; foreground?: boolean; wait?: boolean; next?: boolean };
  let command: string | undefined;
  try {
    const p = parseCli(argv);
    values = p.values;
    command = p.positionals[0];
  } catch {
    return 60_000;
  }
  const own = (fallback: number) => {
    const t = Number(values.timeout ?? fallback);
    return (Number.isFinite(t) && t > 0 ? t : fallback) * 1000 + 60_000;
  };
  if (command === "run" && values.foreground) return 0;
  // 앱마다 명령을 여러 번 부르고 저장소도 받는다.
  if (command === "setup") return 600_000;
  if (command === "wait") return own(60);
  if (command === "work") return own(120);
  if (command === "ask" && values.wait) return own(600);
  if (command === "done" && values.next) return NEXT_WAIT_MS + 60_000;
  if (command === "inbox" && values.wait) return own(TALK_WAIT_SECONDS);
  return 60_000;
}

/** 보기만 하는 명령. 화면이 자동 갱신으로 부르므로 최근 프로젝트 기록을 바꾸지 않는다. */
export const READ_ONLY = new Set(["resume", "doctor", "impact", "status", "map", "graph", "show", "why", "skill", "skills", "context", "help", "projects"]);
