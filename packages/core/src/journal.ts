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
  private dev?: number;
  private birthtimeMs?: number;
  private offset = 0;
  private size = 0;
  private mtimeMs = 0;
  private ctimeMs = 0;
  private head: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private tail: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private events: TimedEvent[] = [];

  constructor(private readonly path: string) {}

  private reset(st?: Stats): void {
    this.ino = st?.ino;
    this.dev = st?.dev;
    this.birthtimeMs = st?.birthtimeMs;
    this.offset = 0;
    this.size = 0;
    this.mtimeMs = 0;
    this.ctimeMs = 0;
    this.head = Buffer.alloc(0);
    this.tail = Buffer.alloc(0);
    this.events = [];
  }

  private sameFile(st: Stats): boolean {
    return st.ino === this.ino && st.dev === this.dev && st.birthtimeMs === this.birthtimeMs;
  }

  private changed(st: Stats): boolean {
    return st.mtimeMs !== this.mtimeMs || st.ctimeMs !== this.ctimeMs;
  }

  private checkFile(st: Stats): void {
    if (!this.sameFile(st) || st.size < this.size || (st.size === this.size && this.changed(st))) this.reset(st);
  }

  private remember(st: Stats): void {
    this.size = st.size;
    this.mtimeMs = st.mtimeMs;
    this.ctimeMs = st.ctimeMs;
  }

  /** Returns a shallow copy of cached `TimedEvent` objects; callers must treat each event object as read-only. */
  read(): TimedEvent[] {
    let st: Stats;
    try {
      st = statSync(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.reset();
      return [];
    }
    if (this.sameFile(st) && st.size === this.offset && !this.changed(st)) return [...this.events];
    this.checkFile(st);
    if (st.size <= this.offset) {
      this.remember(st);
      return [...this.events];
    }

    let fd: number;
    try {
      fd = openSync(this.path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.reset();
      return [];
    }
    try {
      const fst = fstatSync(fd);
      this.checkFile(fst);
      if (fst.size <= this.offset) {
        this.remember(fst);
        return [...this.events];
      }

      let chunk: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      if (this.offset > 0) {
        const { buffer: headBuf, length: headLen } = this.readRange(fd, 0, this.head.length);
        const tailStart = this.offset - this.tail.length;
        const { buffer: tailAndNew, length: tailAndNewLen } = this.readRange(fd, tailStart, fst.size - tailStart);
        const valid =
          headLen === this.head.length &&
          tailAndNewLen >= this.tail.length &&
          headBuf.subarray(0, headLen).equals(this.head) &&
          tailAndNew.subarray(0, this.tail.length).equals(this.tail);
        if (valid) chunk = tailAndNew.subarray(this.tail.length, tailAndNewLen);
        else this.reset(fst);
      }
      if (this.offset === 0) {
        const { buffer, length } = this.readRange(fd, 0, fst.size);
        chunk = buffer.subarray(0, length);
      }

      const end = chunk.lastIndexOf(0x0a) + 1;
      for (const line of chunk.toString("utf8", 0, end).split("\n")) {
        if (line) this.parseInto(line, this.events);
      }
      if (end > 0) {
        const committed = chunk.subarray(0, end);
        if (this.head.length < 64) {
          this.head = Buffer.concat([this.head, committed.subarray(0, 64 - this.head.length)]);
        }
        this.tail =
          end >= 64
            ? Buffer.from(committed.subarray(end - 64, end))
            : Buffer.from(Buffer.concat([this.tail, committed]).subarray(Math.max(0, this.tail.length + end - 64)));
        this.offset += end;
      }
      this.remember(fst);
      const out = [...this.events];
      if (end < chunk.length) this.parseInto(chunk.toString("utf8", end), out);
      return out;
    } finally {
      closeSync(fd);
    }
  }

  private readRange(fd: number, position: number, size: number): { buffer: Buffer; length: number } {
    const buffer = Buffer.allocUnsafe(size);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, position + length);
      if (n <= 0) break;
      length += n;
    }
    return { buffer, length };
  }

  private parseInto(line: string, events: TimedEvent[]): void {
    try {
      events.push(JSON.parse(line) as TimedEvent);
    } catch {
      // Ignore interrupted records, just as readEvents does.
    }
  }
}
