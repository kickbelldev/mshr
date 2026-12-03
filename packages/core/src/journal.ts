import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import type { Event, TimedEvent } from "./events.js";

/** 호출자가 그래프 잠금을 잡는다. 이전 쓰기가 중간에 끊겼어도 다음 이벤트는 독립된 줄이어야 한다. */
export function appendEvent(path: string, event: Event): void {
  const line = JSON.stringify({ ...event, ts: new Date().toISOString() });
  const fd = openSync(path, "a+");
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    if (size) readSync(fd, last, 0, 1, size - 1);
    const separator = size && last[0] !== 10 ? "\n" : "";
    appendFileSync(fd, separator + line + "\n");
  } finally {
    closeSync(fd);
  }
}

export function readEvents(path: string): TimedEvent[] {
  if (!existsSync(path)) return [];
  const events: TimedEvent[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line) as TimedEvent);
    } catch {
      // 쓰는 중이거나 중간에 끊긴 줄. 앞뒤의 완전한 이벤트는 보존한다.
    }
  }
  return events;
}
