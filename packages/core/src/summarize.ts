import { limitSummary } from "./summary-limit.js";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

const SUMMARY_LINES = 5;
// CSI(색·커서), OSC(제목·링크, BEL이나 ST로 끝남), 그 밖의 ESC 시퀀스(문자 집합 지정 ESC ( B, 키패드 ESC = 등)
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g;
const MAX_ERROR_LINES = 8;
const ERROR_LINE = /\b(error|errors|fail|failed|failure|failing|not ok|assert\w*|expected|actual|exception|panic|fatal|cannot|unable|undefined|traceback|denied)\b|not found|no such file|✗|×|✖/i;
/** 테스트 러너가 마지막에 찍는 시간·집계 줄. 요약에 넣어도 정보가 없다. */
const NOISE_LINE = /^[#ℹ▶✔]?\s*(duration_ms|duration|time|start at|todo|skipped|cancelled)\b/i;

/** 터미널에 보이는 대로의 한 줄: 색과 커서 표시를 빼고, 덮어쓴 줄(\r)은 마지막 것만 남긴다. */
export function visibleLine(raw: string): string {
  const visible = raw.replace(ANSI, "").replace(/\r+$/, "");
  return visible.slice(visible.lastIndexOf("\r") + 1).trimEnd();
}

/** 내용이 있는 줄. 빈 줄과, 테스트 러너가 찍는 시간·집계 줄은 아니다. */
export const saysSomething = (line: string): boolean => line.trim() !== "" && !NOISE_LINE.test(line.trimStart());
/** 실패한 까닭일 수 있는 줄. */
export const looksLikeError = (line: string): boolean => ERROR_LINE.test(line) && saysSomething(line);

/**
 * 성공이면 마지막 몇 줄. 실패면 오류처럼 보이는 줄을 먼저 골라 주고 마지막 몇 줄을 붙인다.
 * 마지막 줄만으로는 실패 원인이 안 보이는 경우가 많다 (테스트 러너는 끝에 시간을 찍는다).
 */
function createSummaryAccumulator(exitCode: number, report?: string) {
  let pattern: RegExp | undefined;
  if (report) {
    try {
      pattern = new RegExp(report, "i");
    } catch {
      // An invalid report pattern uses the default summary.
    }
  }
  const picked: string[] = [];
  const useful: string[] = [];
  const errors = new Set<string>();
  const recent = (lines: string[], line: string, limit: number) => {
    lines.push(line);
    if (lines.length > limit) lines.shift();
  };
  return {
    line(raw: string) {
      const line = visibleLine(raw.slice(-MAX_LINE_LENGTH));
      const trimmed = line.trimStart();
      if (!trimmed) return;
      if (pattern?.test(line)) recent(picked, line, SUMMARY_LINES);
      if (NOISE_LINE.test(trimmed)) return;
      recent(useful, line, exitCode === 0 ? SUMMARY_LINES : 3);
      if (exitCode !== 0 && errors.size < MAX_ERROR_LINES && ERROR_LINE.test(line)) errors.add(trimmed);
    },
    result() {
      const header = `exit ${exitCode}`;
      if (picked.length) return limitSummary([header, ...picked].join("\n"));
      const tail = useful.filter((line) => !errors.has(line.trim()));
      return limitSummary([header, ...errors, ...(errors.size && tail.length ? ["..."] : []), ...tail].join("\n"));
    },
  };
}

const MAX_LINE_LENGTH = 1024 * 1024;

export function summarize(exitCode: number, log: string, report?: string): string {
  const summary = createSummaryAccumulator(exitCode, report);
  for (const line of log.split("\n")) summary.line(line);
  return summary.result();
}

export function summarizeFile(path: string, exitCode: number, report?: string): string {
  const summary = createSummaryAccumulator(exitCode, report);
  const decoder = new StringDecoder("utf8");
  let carry = "";
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let length: number;
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      const lines = decoder.write(buffer.subarray(0, length)).split("\n");
      if (lines.length === 1) {
        carry = (carry + lines[0]!).slice(-MAX_LINE_LENGTH);
        continue;
      }
      summary.line(carry + lines[0]!);
      for (let i = 1; i < lines.length - 1; i++) summary.line(lines[i]!);
      carry = lines.at(-1)!;
    }
  } finally {
    closeSync(fd);
  }
  summary.line(carry + decoder.end());
  return summary.result();
}

export function readTailForAgent(path: string, maxBytes = 4 * 1024 * 1024): string {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.allocUnsafe(size - start);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, start + length);
      if (!n) break;
      length += n;
    }
    let first = 0;
    if (start > 0) {
      const nl = buffer.indexOf(0x0a, 0);
      if (nl !== -1 && nl + 1 < length) first = nl + 1;
      else while (first < length && (buffer[first]! & 0xc0) === 0x80) first++;
    }
    return buffer.toString("utf8", first, length);
  } finally {
    closeSync(fd);
  }
}
