import { limitSummary } from "./summary-limit.js";
import { readTailForAgent, summarize, summarizeFile } from "./summarize.js";

const AGENT_SUMMARY_LINES = 8;

export interface AgentResult {
  summary: string;
  failed: boolean;
  /** 러너가 알려 준 비용(USD). claude --output-format json일 때. */
  costUsd?: number;
}

/** claude --output-format json이 마지막에 내는 결과. 다른 필드가 많아 로그 원문으로는 이유가 보이지 않는다. */
interface CliResult {
  type?: string;
  subtype?: string;
  result?: string;
  /** result 없이 끝난 실패(턴 초과 등)의 이유. */
  errors?: unknown[];
  is_error?: boolean;
  total_cost_usd?: number;
}

function parseObject(text: string): CliResult | undefined {
  try {
    const j: unknown = JSON.parse(text);
    return j && typeof j === "object" && !Array.isArray(j) ? (j as CliResult) : undefined;
  } catch {
    return undefined; // 일반 텍스트 출력
  }
}

/** 로그에서 결과 JSON을 찾는다. rest: 그것을 뺀 나머지 출력(stderr 등). */
function findResult(log: string): { result: CliResult; rest: string } | undefined {
  const trimmed = log.trim();
  const start = trimmed.startsWith("{") ? 0 : trimmed.lastIndexOf("\n{") + 1;
  const last = trimmed[start] === "{" ? parseObject(trimmed.slice(start)) : undefined;
  if (last) return { result: last, rest: trimmed.slice(0, start) };
  // stdout과 stderr가 한 로그에 섞여, 결과 줄 뒤에 다른 줄이 올 수 있다.
  const lines = trimmed.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const result = lines[i]!.startsWith("{") ? parseObject(lines[i]!) : undefined;
    if (result?.type === "result") return { result, rest: lines.filter((_, k) => k !== i).join("\n") };
  }
  return undefined;
}

const strip = (l: string) => l.replace(/[*_`>#]/g, "").trim();
/** 마지막 줄이 FAILED: <이유>면 실패. "FAILED: no" 같은 부정 답은 실패가 아니다. */
const FAILED_LINE = /^FAILED:\s*(?!(no|none|nothing|n\/a)\b)\S/i;

/**
 * 헤드리스 에이전트의 로그와 종료 코드를 해석한다: 요약, 실패 판정, 비용. 실패면 이유가 요약의 첫 줄이다.
 * 에이전트가 쓴 글에서는 마지막 줄의 FAILED: 표시만 본다 (본문 중간의 FAILED는 무시).
 */
export function readAgentResult(logPath: string, exitCode: number): AgentResult {
  const log = readTailForAgent(logPath);
  const found = findResult(log);
  // JSON이 없으면 셸 명령의 실패와 같다: 로그 전체에서 오류 줄을 고른다.
  if (!found && exitCode !== 0) return { summary: summarizeFile(logPath, exitCode), failed: true };
  return agentSummary(log, exitCode, found);
}

export function agentSummary(log: string, exitCode = 0, found = findResult(log)): AgentResult {
  const cli = found?.result;
  const text = typeof cli?.result === "string" ? cli.result : cli?.errors?.length ? cli.errors.map(String).join("\n") : undefined;
  const isError = cli?.is_error === true;
  const lines = (text ?? (isError ? "" : log))
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const last = strip(lines.at(-1) ?? "");
  const failedLine = FAILED_LINE.test(last);
  const body = /^DONE[.!]?$/.test(last) || /^FAILED:/i.test(last) ? lines.slice(0, -1) : lines;
  const tail = body.slice(-AGENT_SUMMARY_LINES);
  const cost = typeof cli?.total_cost_usd === "number" ? { costUsd: cli.total_cost_usd } : {};
  if (failedLine) return { summary: limitSummary([last, ...tail].join("\n")), failed: true, ...cost };
  if (isError) {
    const [reason = cli.subtype ?? "no reason given", ...more] = tail;
    return { summary: limitSummary([`agent error: ${reason}`, ...more].join("\n")), failed: true, ...cost };
  }
  // 에이전트는 실패라고 하지 않았는데 명령이 실패했다: 이유는 나머지 출력에 있다.
  if (exitCode !== 0) return { summary: summarize(exitCode, [...tail, found?.rest ?? ""].join("\n")), failed: true, ...cost };
  return { summary: limitSummary(tail.join("\n")), failed: false, ...cost };
}
