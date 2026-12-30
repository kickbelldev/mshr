/** 적어 둔 프로세스가 아직 그 프로세스인가. PID는 다시 쓰이므로 시작한 때까지 견준다. */
import { processStart } from "@mshr/core";

export interface Running { pid: number; started: string }

export const runningNow = (pid = process.pid): Running => ({ pid, started: processStart(pid) });

export function isAlive(process: Running | undefined): boolean {
  try {
    return !!process && processStart(process.pid) === process.started;
  } catch {
    return false;
  }
}
