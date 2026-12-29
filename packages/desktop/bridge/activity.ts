/**
 * 태스크를 맡은 서브에이전트가 한 일. 리드(claude -p)가 찍은 기록에 서브에이전트의 줄도 함께 있고, 그 줄에는
 * 서브에이전트를 띄운 Agent 호출의 번호(parent_tool_use_id)가 붙어 있다. 그 호출이 어느 태스크였는지는 맡긴 말의 첫 줄
 * (core의 buildPrompt)이 말해 준다. 서브에이전트가 끝내면서 다음 태스크를 스스로 가져가면(msh done --next) 그 명령의 출력에 같은 첫 줄이 있다.
 */
import { physical } from "@mshr/core";
import { Lines } from "./lines.js";

export type How = "read" | "search" | "write" | "edit" | "run" | "other";
export interface Did {
  kind: "did";
  /** 이 호출의 번호 */
  call: string;
  how: How;
  /** 무엇을: 파일, 명령, 찾은 말 */
  what: string;
  /** 고친 글: 전과 후 */
  change?: [old: string, now: string][];
  /** 고친 파일의 절대 경로 */
  at?: string;
  /** open: 아직 결과가 없다. */
  state: "open" | "done" | "failed";
  output?: string;
}
export type Step = { kind: "said"; text: string } | Did;

type Json = Record<string, any>;

/** 한 번에 남겨 두는 출력. 앞과 뒤가 중요하고 가운데는 버려도 된다. */
const OUTPUT = 24_000;
const kept = (text: string) => (text.length > OUTPUT ? `${text.slice(0, OUTPUT / 3)}\n…\n${text.slice(-OUTPUT * 2 / 3)}` : text);

const TASK = /^You are running one step \("([^"]+)"/m;
/** 태스크를 끝내면서 다음 것을 받는 명령. 다른 명령이 우연히 같은 글을 찍은 것과 구별한다. */
const GOES_ON = /(^|[\s/])msh(\.mjs)?\s[^]*\bdone\s[^]*--next\b/;
/** 배정 번호는 이 태스크를 끝낼 수 있는 값이라 화면에 두지 않는다. */
const hidden = (command: string) => command.replace(/(--claim[= ]+)\S+/g, "$1…");

function didOf(part: Json, inside: (path: string) => string): Did {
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
    case "Bash": return as("run", hidden(String(input.command ?? "")));
  }
  return as("other", [part.name, input.description ?? input.skill].filter(Boolean).join(" "));
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part: Json) => part.text ?? "").filter(Boolean).join("\n") : "";

export class Activity {
  private lines: Lines;
  /** Agent 호출 → 태스크. 서브에이전트가 또 띄운 서브에이전트의 일도 그 태스크의 일이다. */
  private owner = new Map<string, string>();
  private steps = new Map<string, Step[]>();
  private open = new Map<string, { did: Did; task: string }>();
  /** 태스크마다 고친 파일. 다시 맡겨도 지난번에 고친 것이 코드에 남아 있으므로 함께 센다. */
  private wrote = new Map<string, Set<string>>();

  /** folders: 경로를 짧게 부르는 법. label이 비어 있으면 그 폴더 안의 경로만 적는다. */
  constructor(path: string, private folders: { path: string; label: string }[]) {
    this.lines = new Lines(path);
  }

  /** 그 태스크를 마지막으로 맡은 서브에이전트가 한 일. 맡긴 기록이 없으면 undefined. */
  of(task: string): Step[] | undefined {
    this.read();
    return this.steps.get(task);
  }

  /** 태스크마다 고친 파일(절대 경로). 맡긴 순서다. 명령이 바꾼 파일은 알 수 없다. */
  files(): ReadonlyMap<string, ReadonlySet<string>> {
    this.read();
    return this.wrote;
  }

  private read(): void {
    for (const line of this.lines.read()) this.take(line);
  }

  private take(line: string): void {
    let event: Json;
    try {
      event = JSON.parse(line) as Json;
    } catch {
      return;
    }
    if ((event.type !== "assistant" && event.type !== "user") || !Array.isArray(event.message?.content)) return;
    const task = event.parent_tool_use_id ? this.owner.get(event.parent_tool_use_id) : undefined;
    const steps = task === undefined ? undefined : this.steps.get(task);
    for (const part of event.message.content as Json[]) {
      if (part.type === "tool_use" && (part.name === "Agent" || part.name === "Task")) this.hand(part, task);
      if (task === undefined || !steps) continue;
      // user 줄의 글은 맡긴 말이다. 무엇을 맡겼는지는 태스크에 따로 있다.
      if (event.type === "assistant" && part.type === "text" && part.text?.trim()) steps.push({ kind: "said", text: part.text.trim() });
      if (part.type === "tool_use") {
        const did = didOf(part, (path) => this.short(path));
        steps.push(did);
        this.open.set(did.call, { did, task });
      }
      if (part.type === "tool_result") {
        const open = this.open.get(part.tool_use_id);
        this.open.delete(part.tool_use_id);
        if (!open) continue;
        Object.assign(open.did, { state: part.is_error ? "failed" : "done", output: kept(textOf(part.content)) });
        if (open.did.at && !part.is_error) this.wrote.get(open.task)!.add(open.did.at);
        const next = open.did.how === "run" && open.did.state === "done" && GOES_ON.test(open.did.what) ? TASK.exec(open.did.output!)?.[1] : undefined;
        if (next !== undefined) this.start(event.parent_tool_use_id, next);
      }
    }
  }

  private short(path: string): string {
    const folder = this.folders.find((folder) => path.startsWith(`${folder.path}/`));
    return folder ? (folder.label && `${folder.label}/`) + path.slice(folder.path.length + 1) : path;
  }

  /** 이 서브에이전트가 이제부터 하는 일은 이 태스크의 것이다. 다시 맡겼으면 새로 시작한다. */
  private start(agent: string, task: string): void {
    this.owner.set(agent, task);
    this.steps.set(task, []);
    if (!this.wrote.has(task)) this.wrote.set(task, new Set());
  }

  private hand(part: Json, within?: string): void {
    const task = TASK.exec(String(part.input?.prompt ?? ""))?.[1];
    if (within) this.owner.set(part.id, within);
    else if (task !== undefined) this.start(part.id, task);
  }
}
