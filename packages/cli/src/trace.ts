import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stateHome } from "./recent.js";

/**
 * 세션마다 마지막 msh 호출의 실제 대상 (~/.local/state/mshr/sessions/<세션>.json).
 * 에이전트 세션(Claude Code의 CLAUDE_CODE_SESSION_ID, 또는 MSHR_SESSION)에서 msh가 그래프를 다루면 msh 스스로
 * 자기가 실제로 돈 프로젝트 루트와 그래프를 적는다. 패널은 셸 명령 글을 해석하지 않고 이 사실만 읽는다:
 * 조건 분기, 변수 확장, export, 서브셸 무엇이든 실제로 돈 호출만 남는다.
 * 패널·MCP의 조회처럼 화면이 스스로 읽는 호출은 MSHR_NO_TRACE=1로 적지 않는다.
 */
export type CallRecord = { id: string; at: number; dir: string; graph?: string; command: string };

const DIR = () => join(stateHome(), "sessions");
const KEEP_MS = 7 * 24 * 3600 * 1000;

export const sessionOf = (env = process.env): string | undefined => {
  const s = env.MSHR_SESSION || env.CLAUDE_CODE_SESSION_ID;
  return s && /^[\w.-]{1,128}$/.test(s) ? s : undefined;
};

/** 세션 기록 파일 경로. 화면은 이 파일이 바뀌었는지(stat)만 보고, 바뀌었을 때만 msh last로 읽는다. */
export const recordPath = (session: string): string => join(DIR(), `${session}.json`);

export function recordCall(session: string, call: Omit<CallRecord, "id" | "at">, at = Date.now()): void {
  try {
    mkdirSync(DIR(), { recursive: true });
    const rec: CallRecord = { id: `${at}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, at, ...call };
    const file = recordPath(session);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec) + "\n");
    renameSync(tmp, file); // 한 번에 바뀐다: 읽는 쪽이 반쯤 쓴 기록을 보지 않는다
    for (const f of readdirSync(DIR())) {
      const p = join(DIR(), f);
      if (at - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true });
    }
  } catch {
    // 기록은 덤이다: 실패해도 명령은 그대로.
  }
}

export function lastCall(session: string): CallRecord | undefined {
  try {
    const r = JSON.parse(readFileSync(recordPath(session), "utf8")) as CallRecord;
    return typeof r.id === "string" && typeof r.dir === "string" ? r : undefined;
  } catch {
    return undefined;
  }
}
