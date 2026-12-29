import { createWriteStream } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { headlineOf } from "./headline.js";
import { limitSummary } from "./summary-limit.js";
import { readTailForAgent, summarize, summarizeFile } from "./summarize.js";

const AGENT_SUMMARY_LINES = 8;

export interface AgentResult {
  summary: string;
  failed: boolean;
  /** 러너가 알려 준 비용(USD). claude일 때. */
  costUsd?: number;
}

/**
 * claude --output-format stream-json이 찍는 것을 나눠 적는다: 한 일은 steps에, 결과와 JSON이 아닌 줄은 log에.
 * 그래서 log는 --output-format json으로 돌린 것과 같고, 그것을 읽는 쪽(요약, 캐시, 뒤의 작업)은 둘을 가리지 않는다.
 * end는 줄바꿈 없이 끝난 마지막 줄까지 적는다.
 */
export function splitSteps(out: Readable, log: Writable, steps: string): { end: () => void } {
  const file = createWriteStream(steps);
  let rest: Buffer[] = [];
  const put = (line: Buffer) => {
    const text = line.toString("utf8");
    const type = text.startsWith("{") ? parseObject(text)?.type : undefined;
    (type === undefined || type === "result" ? log : file).write(line);
  };
  out.on("data", (chunk: Buffer) => {
    let from = 0;
    for (let nl; (nl = chunk.indexOf(0x0a, from)) !== -1; from = nl + 1) {
      put(Buffer.concat([...rest, chunk.subarray(from, nl + 1)]));
      rest = [];
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  });
  return {
    end: () => {
      if (rest.length) put(Buffer.concat(rest));
      file.end();
    },
  };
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

/**
 * codex exec는 진행 기록(stderr) 끝에 `codex` 줄과 답을, 그 뒤에 `tokens used`와 숫자를 찍고 답을 stdout에 한 번 더 낸다.
 * 두 스트림이 한 로그에 섞이므로 stdout의 답이 먼저 왔으면 기록 속의 답을 읽는다.
 */
function codexReply(log: string): string | undefined {
  const lines = log.trimEnd().split("\n").map((l) => l.trimEnd());
  const used = lines.lastIndexOf("tokens used");
  const start = used < 0 ? -1 : lines.lastIndexOf("codex", used);
  if (start < 0 || !/^[\d,]+$/.test(lines[used + 1] ?? "")) return undefined;
  const after = lines.slice(used + 2).join("\n");
  return after.trim() ? after : lines.slice(start + 1, used).join("\n");
}

/** 긴 보고는 핵심 줄과 마지막 줄들을 남긴다. 핵심 줄은 화면이 고르는 것과 같다 (headline.ts). */
function shorten(lines: string[]): string[] {
  if (lines.length <= AGENT_SUMMARY_LINES) return lines;
  const tail = lines.slice(1 - AGENT_SUMMARY_LINES);
  const key = headlineOf("agent", lines.join("\n"))!;
  return tail.some((l) => l.trim() === key) ? tail : [key, "...", ...tail];
}

const strip = (l: string) => l.replace(/[*_`>#]/g, "").trim();
/**
 * 실패가 없다는 답: 부정하는 말만으로 끝나거나 바로 문장 부호가 온다 ("no", "none.", "no errors", "no. all good").
 * "no access to X"처럼 말이 이어지면 실패한 이유다.
 */
const NO_FAILURE = String.raw`(?:none|nothing|n/a|no(?:\s+(?:failures?|errors?|issues?|problems?))?)(?=$|[.,;:!](?:\s|$)|\s+[-–—(])`;
/** 마지막 줄이 FAILED:면 실패. 이유가 없어도 실패고, 실패가 없다는 답만 아니다. */
const FAILED_LINE = new RegExp(String.raw`^FAILED:(?!\s*${NO_FAILURE})`, "i");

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
  const lines = (text ?? (isError ? "" : (codexReply(log) ?? log)))
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const last = strip(lines.at(-1) ?? "");
  const failedLine = FAILED_LINE.test(last);
  const body = /^DONE[.!]?$/.test(last) || /^FAILED:/i.test(last) ? lines.slice(0, -1) : lines;
  const report = shorten(body);
  const cost = typeof cli?.total_cost_usd === "number" ? { costUsd: cli.total_cost_usd } : {};
  if (failedLine) return { summary: limitSummary([last, ...report].join("\n")), failed: true, ...cost };
  if (isError) {
    const [reason = cli.subtype ?? "no reason given", ...more] = report;
    return { summary: limitSummary([`agent error: ${reason}`, ...more].join("\n")), failed: true, ...cost };
  }
  // 에이전트는 실패라고 하지 않았는데 명령이 실패했다: 이유는 나머지 출력에 있다.
  if (exitCode !== 0) return { summary: summarize(exitCode, [...report, found?.rest ?? ""].join("\n")), failed: true, ...cost };
  return { summary: limitSummary(report.join("\n")), failed: false, ...cost };
}
