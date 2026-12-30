/** 리드의 기록(lead.jsonl)에서 앱이 쓰는 것을 읽는다. 에이전트가 찍은 것 그대로에, 앱이 새 차례와 준비 명령을 한 줄씩 끼워 적는다. */
import { Lines, sizeOf } from "../../lib/lines.js";
import { AGENTS, type AgentName, type Entry } from "../agent/agents.js";
import { failureText, SETUP, type Setup } from "./setup.js";

/** 앱이 로그에 직접 남기는 줄: 여기서 새 차례가 시작한다. text는 사용자가 한 말. 앱이 대신 전한 것(지도에서 한 답)이면 없다. */
const TURN = "mshr.turn";
export const turnLine = (text?: string): string => JSON.stringify({ type: TURN, at: Date.now(), text }) + "\n";

/** 사용자가 한 말과, 차례마다 리드가 마지막으로 한 말. failed: 준비 명령이 실패했다고 앱이 알리는 말. */
export type Talk = { mine: boolean; text: string; failed?: true }[];

/** 에이전트가 찍은 것에서 앱이 쓰는 것을 모은다. from: 기록의 여기서부터 읽는다. 그러면 마지막 차례에 관한 것만 믿을 수 있다. */
class Log {
  /** 지금 차례에 나온 것 */
  entries: Entry[] = [];
  session?: string;
  private before: Talk = [];
  /** JSON이 아닌 줄. 에이전트가 시작하지 못하거나 죽으면 이유를 글로만 찍는다 (모르는 옵션, 오류 자취). */
  noise = "";
  setup?: Setup;
  private lines: Lines;
  /** 이번 차례가 시작한 줄을 읽었다. */
  private turned = false;
  constructor(path: string, private agent: AgentName, from = 0) {
    this.lines = new Lines(path, from);
  }

  read(): this {
    for (const line of this.lines.read()) this.take(line);
    return this;
  }

  private take(line: string): void {
    if (!line.trim()) return;
    let event: { type?: string; text?: string } & Partial<Setup>;
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      this.noise = `${this.noise}${line}\n`.slice(-2000);
      return;
    }
    if (event.type === TURN) {
      this.before = [...this.talk(), ...(event.text ? [{ mine: true, text: event.text }] : [])];
      this.entries = [];
      this.turned = true;
      this.noise = "";
      return;
    }
    if (event.type === SETUP) {
      this.setup = event as Setup;
      if (this.setup.state === "failed") this.before = [...this.before, { mine: false, text: failureText(this.setup.failures), failed: true }];
      return;
    }
    const read = AGENTS[this.agent].read(event);
    this.entries.push(...read);
    for (const entry of read) if (entry.kind === "session") this.session = entry.id;
  }

  /** 마지막 차례가 어떻게 됐는지 알 만큼 읽었는가. */
  get settled(): boolean {
    return this.turned || !!this.last("ended")?.text;
  }

  /** 에이전트가 말없이 끝나면 찍은 글이라도 보인다. */
  said(running: boolean): string | undefined {
    const ended = this.last("ended");
    return ended?.text || (!running && !ended && this.noise.trim()) || this.last("said")?.text;
  }

  talk(running = false): Talk {
    const said = this.said(running);
    return said ? [...this.before, { mine: false, text: said }] : this.before;
  }

  last<K extends Entry["kind"]>(kind: K) {
    return this.entries.findLast((e): e is Extract<Entry, { kind: K }> => e.kind === kind);
  }
}

/** 쉬는 리드의 기록에서 처음에 읽어 보는 길이. 마지막 보고는 대개 이 안에 있다. */
const TAIL = 1 << 16;

/**
 * 리드 하나의 기록. 일이 길면 수십 MB가 되므로, 쉬는 리드는 끝에서부터 마지막 차례를 알 만큼만 읽는다.
 * 나눈 말을 보이거나 하던 대화를 이을 때 처음부터 읽고, 그 뒤로는 새로 생긴 것만 이어 읽는다.
 */
export class LeadLog {
  private log?: Log;
  private tail?: { size: number; log: Log };
  constructor(private path: string, private agent: AgentName) {}

  /** 처음부터 모두. */
  whole(): Log {
    this.tail = undefined;
    return (this.log ??= new Log(this.path, this.agent)).read();
  }

  /** 마지막 차례. 도는 동안에는 계속 늘어나므로 처음부터 이어 읽는다. */
  latest(running: boolean): Pick<Log, "said" | "last" | "setup"> {
    if (running || this.log) return this.whole();
    const size = sizeOf(this.path);
    if (this.tail?.size !== size) this.tail = { size, log: this.end(size) };
    return this.tail.log;
  }

  private end(size: number): Log {
    for (let length = TAIL; length < size; length *= 4) {
      const log = new Log(this.path, this.agent, size - length).read();
      if (log.settled) return log;
    }
    return new Log(this.path, this.agent).read();
  }
}
