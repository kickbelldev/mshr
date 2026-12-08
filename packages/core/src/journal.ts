import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync, type Stats } from "node:fs";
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

/** Only newline-terminated records are cached. A readable final record is provisional until its newline arrives. */
export class EventReader {
  private ino?: number;
  private offset = 0;
  private size = 0;
  private mtimeMs = 0;
  private ctimeMs = 0;
  private events: TimedEvent[] = [];

  constructor(private readonly path: string) {}

  private reset(ino?: number): void {
    this.ino = ino;
    this.offset = 0;
    this.size = 0;
    this.mtimeMs = 0;
    this.ctimeMs = 0;
    this.events = [];
  }

  private changed(st: Stats): boolean {
    return st.mtimeMs !== this.mtimeMs || st.ctimeMs !== this.ctimeMs;
  }

  private checkFile(st: Stats): void {
    if (st.ino !== this.ino || st.size < this.size || (st.size === this.size && this.changed(st))) this.reset(st.ino);
  }

  private remember(st: Stats): void {
    this.size = st.size;
    this.mtimeMs = st.mtimeMs;
    this.ctimeMs = st.ctimeMs;
  }

  read(): TimedEvent[] {
    let st: Stats;
    try {
      st = statSync(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.reset();
      return [];
    }
    if (st.ino === this.ino && st.size === this.offset && !this.changed(st)) return [...this.events];
    this.checkFile(st);
    if (st.size <= this.offset) {
      this.remember(st);
      return [...this.events];
    }

    const fd = openSync(this.path, "r");
    try {
      const fst = fstatSync(fd);
      this.checkFile(fst);
      const buffer = Buffer.allocUnsafe(fst.size - this.offset);
      let length = 0;
      while (length < buffer.length) {
        const n = readSync(fd, buffer, length, buffer.length - length, this.offset + length);
        if (n <= 0) break;
        length += n;
      }
      const chunk = buffer.subarray(0, length);
      const end = chunk.lastIndexOf(0x0a) + 1;
      for (const line of chunk.toString("utf8", 0, end).split("\n")) {
        if (line) this.parseInto(line, this.events);
      }
      this.offset += end;
      this.remember(fst);
      const out = [...this.events];
      if (end < length) this.parseInto(chunk.toString("utf8", end), out);
      return out;
    } finally {
      closeSync(fd);
    }
  }

  private parseInto(line: string, events: TimedEvent[]): void {
    try {
      events.push(JSON.parse(line) as TimedEvent);
    } catch {
      // Ignore interrupted records, just as readEvents does.
    }
  }
}
