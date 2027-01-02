/** Claude Code가 찍은 기록(stream-json)에서 한 일을 읽는다. */
import { physical } from "@mshr/core";
import { isInside } from "@mshr/project";
import { Lines } from "../../lib/lines.js";
import { writesIn } from "./shell-writes.js";
import { heldAfter, kept, parsed, ranIn, short, takenBy, taskIn, wroteBy, type Did, type Folders, type How, type Step, type Wrote } from "./steps.js";

type Json = Record<string, any>;

function didOf(part: Json, folders: Folders, cwd: string | undefined): Did {
  const inside = (path: string) => short(path, folders);
  const input: Json = part.input ?? {};
  const as = (how: How, what: unknown): Did => ({ kind: "did", call: part.id, how, what: String(what ?? ""), state: "open" });
  const changing = (how: How, path: unknown, old: unknown, now: unknown): Did => ({ ...as(how, inside(String(path ?? ""))), at: physical(String(path ?? "")), change: [[String(old ?? ""), String(now ?? "")]] });
  switch (part.name) {
    case "Read": return as("read", inside(input.file_path ?? ""));
    case "Glob":
    case "Grep": return as("search", input.pattern);
    case "WebSearch": return as("search", input.query);
    case "WebFetch": return as("read", input.url);
    case "Write": return changing("write", input.file_path, "", input.content);
    case "Edit": return changing("edit", input.file_path, input.old_string, input.new_string);
    case "NotebookEdit": return changing("edit", input.notebook_path, "", input.new_source);
    case "Bash": return { ...as("run", ""), ...ranIn(String(input.command ?? ""), cwd, folders) };
  }
  return as("other", [part.name, input.description ?? input.skill].filter(Boolean).join(" "));
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part: Json) => part.text ?? "").filter(Boolean).join("\n") : "";

/** 도구가 실패한 까닭은 모델이 읽을 표시로 감싸여 온다. */
const outputOf = (content: unknown) => kept(textOf(content).replace(/^<tool_use_error>([^]*)<\/tool_use_error>$/, "$1"));

/** 한 줄에 든 말과 호출. 아니면 빈 목록. */
const partsOf = (event: Json | undefined): Json[] => (event?.type === "assistant" || event?.type === "user") && Array.isArray(event.message?.content) ? event.message.content : [];

/** 한 태스크가 한 일을 차례로 모은다. */
class Steps {
  list: Step[] = [];

  /**
   * wrote: 고친 파일. 다시 맡겨도 지난번에 고친 것이 코드에 남아 있으므로 이어서 모은다.
   * open: 결과를 기다리는 호출. 그 사이 에이전트가 다음 태스크로 넘어갈 수 있어 한 기록의 태스크들이 함께 쓴다.
   */
  constructor(private open: Map<string, { did: Did; wrote: Set<string> }>, readonly wrote = new Set<string>()) {}

  /** 끝난 호출이 있으면 돌려준다. */
  add({ type, tool_result_meta }: Json, part: Json, folders: Folders, cwd: string | undefined): Did | undefined {
    // user 줄의 글은 맡긴 말이다. 무엇을 맡겼는지는 태스크에 따로 있다.
    if (type === "assistant" && part.type === "text" && part.text?.trim()) this.list.push({ kind: "said", text: part.text.trim() });
    if (part.type === "tool_use") {
      const did = didOf(part, folders, cwd);
      this.list.push(did);
      this.open.set(did.call, { did, wrote: this.wrote });
    }
    const { did, wrote } = (part.type === "tool_result" && this.open.get(part.tool_use_id)) || {};
    if (did && wrote) {
      this.open.delete(did.call);
      const refused = Array.isArray(tool_result_meta) && tool_result_meta.some((meta: Json) => meta.id === did.call && meta.non_execution_kind);
      Object.assign(did, { state: part.is_error ? "failed" : "done", output: outputOf(part.content), ...(part.is_error && refused ? { refused } : {}) });
      for (const at of wroteBy(did)) wrote.add(at);
    }
    return did;
  }
}

/**
 * 태스크를 맡은 서브에이전트가 한 일. 리드(claude -p)가 찍은 기록에 서브에이전트의 줄도 함께 있고, 그 줄에는
 * 서브에이전트를 띄운 Agent 호출의 번호(parent_tool_use_id)가 붙어 있다. 그 호출이 어느 태스크였는지는 맡긴 말이 말해 준다.
 * 하나를 끝내고 스스로 다음 태스크를 가져가기도 한다(takenBy). 작은 일은 리드가 직접 맡아 한다(heldAfter).
 */
export class ClaudeLead {
  private lines: Lines;
  /** Agent 호출 → 태스크. 서브에이전트가 또 띄운 서브에이전트의 일도 그 태스크의 일이다. */
  private owner = new Map<string, string>();
  /** 서브에이전트의 번호 → 그것을 띄운 Agent 호출 */
  private calls = new Map<string, string>();
  private tasks = new Map<string, Steps>();
  private open = new Map();
  /** 리드가 태스크 밖에서 한 일. 고친 파일만 본다. */
  private mine = new Steps(this.open);
  /** 리드가 직접 맡아 하고 있는 태스크 */
  private held?: string;
  /** 서브에이전트의 명령은 언제나 리드가 시작한 폴더에서 시작한다. */
  private cwd?: string;

  constructor(path: string, private folders: Folders) {
    this.lines = new Lines(path);
  }

  /** 그 태스크를 마지막으로 맡은 서브에이전트나 리드가 한 일. 맡긴 기록이 없으면 undefined. */
  of(task: string): Step[] | undefined {
    this.read();
    return this.tasks.get(task)?.list;
  }

  /** 맡긴 순서다. */
  wrote(): Wrote {
    this.read();
    return new Map([...this.tasks].map(([task, { wrote }]) => [task, wrote]));
  }

  /** 그 번호의 서브에이전트가 지금 맡고 있는 태스크. */
  taskOf(agent: string): string | undefined {
    this.read();
    return this.owner.get(this.calls.get(agent) ?? "");
  }

  /** 리드가 태스크 밖에서 고친 파일. */
  own(): ReadonlySet<string> {
    this.read();
    return this.mine.wrote;
  }

  private read(): void {
    for (const line of this.lines.read()) this.take(parsed(line));
  }

  private take(event: Json | undefined): void {
    if (event?.type === "system" && event.subtype === "init" && event.cwd) this.cwd = event.cwd;
    const call = event?.parent_tool_use_id ?? event?.tool_use_id;
    const agent = event?.agent_id ?? (event?.subtype === "task_started" ? event.task_id : undefined);
    if (agent && call) this.calls.set(agent, call);
    const task = event?.parent_tool_use_id ? this.owner.get(event.parent_tool_use_id) : undefined;
    const steps = task === undefined ? undefined : this.tasks.get(task);
    for (const part of partsOf(event)) {
      if (part.type === "tool_use" && (part.name === "Agent" || part.name === "Task")) this.hand(part, task);
      if (!event?.parent_tool_use_id) {
        const did = (this.tasks.get(this.held ?? "") ?? this.mine).add(event!, part, this.folders, this.cwd);
        this.mine.list = [];
        const now = did && heldAfter(did, this.held);
        if (now) this.held = now.task;
        if (now?.task !== undefined) this.begin(now.task);
        continue;
      }
      const did = steps?.add(event, part, this.folders, this.cwd);
      const next = did && takenBy(did);
      if (next !== undefined) this.start(event.parent_tool_use_id, next);
    }
  }

  private hand(part: Json, within?: string): void {
    const task = taskIn(part.input?.prompt);
    if (within === undefined && task !== undefined) return this.start(part.id, task);
    // 리드가 직접 하는 태스크를 거들라고 띄운 것도 그 태스크의 일이다.
    const its = within ?? this.held;
    if (its !== undefined) this.owner.set(part.id, its);
  }

  /** 이 서브에이전트가 이제부터 하는 일은 이 태스크의 것이다. 다시 맡겼으면 새로 시작한다. */
  private start(agent: string, task: string): void {
    this.owner.set(agent, task);
    this.begin(task);
  }

  private begin(task: string): void {
    this.tasks.set(task, new Steps(this.open, this.tasks.get(task)?.wrote));
  }
}

/** msh가 화면 없이 띄운 claude가 한 일 (core의 stepsPath). 기록 하나가 태스크 하나의 한 번 실행이다. */
export class ClaudeRun {
  private lines: Lines;
  private steps = new Steps(new Map());
  /** 시작한 폴더와, cd로 옮긴 지금 폴더 */
  private start?: string;
  private cwd?: string;

  constructor(path: string, private folders: Folders) {
    this.lines = new Lines(path);
  }

  read(): Step[] {
    for (const line of this.lines.read()) {
      const event = parsed(line);
      // 자기 worktree에서 도는 태스크는 저장소 밖에 있다.
      if (event?.type === "system" && event.subtype === "init" && event.cwd) {
        this.start = this.cwd = event.cwd;
        this.folders = [...this.folders, { path: event.cwd, label: "" }];
      }
      for (const part of partsOf(event)) {
        const did = this.steps.add(event!, part, this.folders, this.cwd);
        // 옮긴 폴더에서 다음 명령이 시작한다. 시작한 폴더를 벗어났으면 되돌아온다.
        if (did?.how === "run" && !did.refused && this.start) {
          const { end } = writesIn(did.what, this.cwd);
          this.cwd = end === undefined || isInside(end, this.start) ? end : this.start;
        }
      }
    }
    return this.steps.list;
  }

  wrote(): ReadonlySet<string> {
    this.read();
    return this.steps.wrote;
  }
}
