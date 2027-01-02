/**
 * Codex 서브에이전트와, 태스크를 직접 맡은 리드가 한 일. codex exec --json은 서브에이전트를 띄웠다는 것과 그 대화의 번호만 알려 준다. 리드가 고친 파일도 이름만 알려 준다. 한 일은 Codex가 대화마다
 * 따로 남기는 기록(<CODEX_HOME>/sessions/<날짜>/rollout-<시각>-<번호>.jsonl)에 있고, 여기서는 읽기만 한다. (codex 0.180에서 확인)
 */
import { readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { namesTask } from "@mshr/codex";
import { physical } from "@mshr/core";
import { Lines } from "../../lib/lines.js";
import { heldAfter, hidden, kept, parsed, ranIn, short, takenBy, taskIn, wroteBy, type Did, type Folders, type How, type Step, type Wrote } from "./steps.js";

type Json = Record<string, any>;

const DAY = 86_400_000;
/** 대화의 기록. 폴더는 시작한 날짜이고, 그 시각은 번호(UUIDv7)의 앞에 있다. 시간대가 달라졌을 수 있어 앞뒤 날도 본다. */
function rolloutOf(home: string, thread: string): string | undefined {
  const at = parseInt(thread.replaceAll("-", "").slice(0, 12), 16);
  for (const day of [at, at - DAY, at + DAY]) {
    const date = new Date(day);
    if (Number.isNaN(date.getTime())) return undefined;
    const dir = join(home, "sessions", String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"));
    try {
      const file = readdirSync(dir).find((name) => name.endsWith(`-${thread}.jsonl`));
      if (file) return join(dir, file);
    } catch {
      // 그날의 기록이 없다.
    }
  }
  return undefined;
}

const pathOf = (place: string) => (place.startsWith("file:") ? fileURLToPath(place) : place);
const textOf = (content: unknown) => (Array.isArray(content) ? content.map((part: Json) => part.text ?? "").join("") : "");
const commandOf = (command: string[]) => (command.length === 3 && command[1]!.startsWith("-") ? command[2]! : command.join(" "));

/** 리드의 기록에는 셸까지 한 줄로 적혀 있다: bash -c '…' */
const unwrapped = (command: string) => /^\S*sh -l?c (["'])([^]*)\1$/.exec(command)?.[2] ?? command;

/** 고친 곳마다 전과 후. */
function hunksOf(diff: string): [string, string][] {
  const hunks: [string[], string[]][] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) hunks.push([[], []]);
    const [old, now] = hunks.at(-1) ?? [[], []];
    if (line.startsWith(" ") || line.startsWith("-")) old.push(line.slice(1));
    if (line.startsWith(" ") || line.startsWith("+")) now.push(line.slice(1));
  }
  return hunks.map(([old, now]) => [old.join("\n"), now.join("\n")]);
}

/** 기다리거나 다른 에이전트와 말하는 것은 태스크에서 한 일로 보이지 않는다. */
const QUIET = new Set(["wait", "write_stdin", "update_plan", "sleep", "wait_agent", "list_agents", "send_message"]);
const quoted = (text: string) => (text.startsWith('"') ? (parsed(text) as unknown as string | undefined) ?? text : text.slice(1, -1));

/**
 * 시작한 호출이 하려는 일. Codex는 끝난 일만 제대로 적고, 하는 중인 것은 모델이 쓴 호출로만 남는다. 요즘 모델은 도구를 부르는
 * 짧은 JavaScript를 쓰므로 거기 적힌 명령과 파일 이름을 찾는다. 끝나면 제대로 적힌 것으로 바뀐다.
 */
function starting(call: Json): Pick<Did, "how" | "what">[] {
  if (QUIET.has(call.name) || call.namespace === "collaboration") return [];
  const text = String(call.input ?? call.arguments ?? "");
  const args = parsed(text);
  if (args?.cmd ?? args?.command) return [{ how: "run", what: [args.cmd ?? args.command].flat().join(" ") }];
  const files = [...text.matchAll(/\*\*\* (Update|Add|Delete) File: ([^\n\\"'`]+)/g)].map(([, how, path]) => ({ how: how === "Add" ? "write" as const : "edit" as const, what: path!.trim() }));
  const commands = [...text.matchAll(/\bcmd:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g)].map(([, command]) => ({ how: "run" as const, what: quoted(command!) }));
  const found = [...files, ...commands];
  return found.length ? found : [{ how: "other", what: call.name === "exec" ? "tools" : call.name }];
}

/** 한 대화에서 태스크 하나를 한 동안. since: 시작한 시각. task: 이름으로만 알면 아직 없다. */
interface Turn { task?: string; since: string; list: Step[]; wrote: Set<string> }

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 에이전트 하나의 대화. 서브에이전트는 하나를 끝내고 스스로 다음 태스크를 가져가기도 한다(takenBy). lead: 리드의 대화라, 직접 맡았을 때만 태스크가 있다(heldAfter). */
class Thread {
  private lines?: Lines;
  private name = "";
  private cwd = "";
  private turns: [Turn, ...Turn[]];
  /** 아직 끝나지 않은 호출 */
  private open = new Map<string, Did[]>();

  constructor(private home: string, private id: string, task: string | undefined, private folders: Folders, private lead = false) {
    this.turns = [{ task, since: "", list: [], wrote: new Set() }];
  }

  read(): void {
    const path = this.lines ? undefined : rolloutOf(this.home, this.id);
    if (path) this.lines = new Lines(path);
    for (const line of this.lines?.read() ?? []) {
      const { type, payload, timestamp = "" } = parsed(line) ?? {};
      if (type === "session_meta" && payload.id === this.id) this.begin(payload, timestamp);
      if (type === "event_msg" && payload.type === "item_completed") this.finished(payload.item, timestamp);
      if (type === "event_msg" && /^(task_complete|turn_aborted)$/.test(payload.type)) this.open.clear();
      if (type === "response_item") this.called(payload);
    }
  }

  /** 지금 하고 있는 태스크. */
  task(ids: string[]): string | undefined {
    return this.now.task ?? ids.find((id) => namesTask(this.name, id));
  }

  /** 그 태스크를 한 동안들. 기록을 찾지 못했으면 없다. */
  of(task: string): { since: string; steps: Step[]; wrote: ReadonlySet<string> }[] {
    return this.turns.filter((turn) => this.lines && (turn.task === undefined ? !this.lead && namesTask(this.name, task) : turn.task === task))
      .map((turn) => ({ ...turn, steps: turn === this.now ? [...turn.list, ...[...this.open.values()].flat()] : turn.list }));
  }

  private get now(): Turn {
    return this.turns.at(-1)!;
  }

  private begin(meta: Json, since: string): void {
    this.turns[0].since = since;
    this.name = basename(meta.agent_path ?? meta.source?.subagent?.thread_spawn?.agent_path ?? "");
    this.cwd = meta.cwd ?? "";
    // 자기 worktree에서 도는 태스크는 저장소 밖에 있다.
    this.folders = [...this.folders, { path: this.cwd, label: "" }];
  }

  private called(item: Json): void {
    // 맡긴 말이 암호가 아니면 이름보다 확실하다. 리드의 대화를 물려받았으면 남에게 간 말도 있다.
    if (!this.lead && item.type === "agent_message" && basename(item.recipient ?? "") === this.name) this.turns[0].task ??= taskIn(textOf(item.content));
    if (item.type === "custom_tool_call" || item.type === "function_call") {
      const doing = starting(item);
      if (doing.length) this.open.clear();
      this.open.set(item.call_id, doing.map(({ how, what }, i) => ({ kind: "did", call: `${item.call_id}/${i}`, how, what: how === "run" ? hidden(what) : how === "other" ? what : this.inside(what), state: "open" })));
    }
    if (item.type === "custom_tool_call_output" || item.type === "function_call_output") {
      // 오래 걸리는 명령은 결과 없이 먼저 돌아오고, 명령은 계속 돈다.
      const said = typeof item.output === "string" ? item.output : textOf(item.output);
      if (!/^(Script|Process) running with /m.test(said.slice(0, 500))) this.open.delete(item.call_id);
    }
  }

  private finished(item: Json, at: string): void {
    if (item.type === "AgentMessage") {
      const text = textOf(item.content).trim();
      if (text) this.now.list.push({ kind: "said", text });
      return;
    }
    const failed = item.status === "failed" || item.status === "declined";
    const add = (how: How, what: string, more: Partial<Did> = {}) => {
      const did: Did = { kind: "did", call: `${item.id}/${what}`, how, what, state: failed ? "failed" : "done", ...(item.status === "declined" ? { refused: true } : {}), ...more };
      this.now.list.push(did);
      for (const at of wroteBy(did)) this.now.wrote.add(at);
      for (const [call, doing] of this.open) this.open.set(call, doing.filter((did) => did.what !== what));
      return did;
    };
    switch (item.type) {
      case "CommandExecution": {
        const { what: command, writes } = ranIn(commandOf(item.command ?? []), pathOf(item.cwd ?? this.cwd), this.folders);
        const output = kept(item.aggregated_output ?? "");
        const parts: Json[] = item.parsed_cmd ?? [];
        // 이름을 알려 주지 않은 서브에이전트도 결과를 적을 때는 어느 태스크인지 안다.
        if (!this.lead) this.now.task ??= /\bmsh\S*\s(?:.*\s)?(?:done|fail)\s+(\S+)\s+--claim/.exec(command)?.[1];
        const only = (type: string) => parts.length > 0 && parts.every((part) => part.type === type);
        if (!failed && only("read")) for (const part of parts) add("read", this.inside(part.path));
        else if (!failed && only("search") && parts[0]!.query) add("search", parts[0]!.query);
        else {
          const did = add("run", command, { output, ...(writes ? { writes } : {}) });
          const taken = takenBy(did);
          const next = this.lead ? heldAfter(did, this.now.task) : taken !== undefined && { task: taken };
          if (next) this.turns.push({ ...next, since: at, list: [], wrote: new Set() });
        }
        for (const [call, doing] of this.open) this.open.set(call, doing.filter((did) => did.what !== command));
        break;
      }
      case "FileChange":
        for (const [path, change] of Object.entries((item.changes ?? {}) as Record<string, Json>)) {
          const text = String(change.content ?? "");
          add(change.type === "add" ? "write" : "edit", this.inside(change.move_path ?? path), {
            at: physical(this.from(change.move_path ?? path)),
            change: change.type === "add" ? [["", text]] : change.type === "delete" ? [[text, ""]] : hunksOf(String(change.unified_diff ?? "")),
            ...(failed ? { output: kept(String(item.stderr ?? "")) } : {}),
          });
        }
        break;
      case "WebSearch":
        add("search", String(item.query ?? ""));
        break;
      case "McpToolCall":
        add("other", [item.server, item.tool].filter(Boolean).join(" "));
        break;
    }
  }

  private inside(path: string): string {
    return short(this.from(path), this.folders);
  }
  private from(path: string): string {
    return resolve(pathOf(this.cwd), path);
  }
}

export class CodexLead {
  private lines: Lines;
  private threads = new Map<string, Thread>();
  private mine = new Set<string>();

  constructor(path: string, private home: string, private folders: Folders) {
    this.lines = new Lines(path);
  }

  /** 리드가 시작한 폴더 */
  private get cwd(): string {
    return this.folders[0]?.path ?? "/";
  }

  /** 그 태스크를 마지막으로 맡은 서브에이전트나 리드가 한 일. 누가 맡았는지, 그 기록이 어디 있는지 모르면 undefined. */
  of(task: string): Step[] | undefined {
    this.read();
    return this.turns(task).at(-1)?.steps;
  }

  /** ids: 지도의 태스크. 이름만 남은 대화가 어느 태스크인지는 여기서 찾는다. 맡긴 순서다. */
  wrote(ids: string[]): Wrote {
    this.read();
    const tasks = ids.map((id) => ({ id, turns: this.turns(id) })).filter(({ turns }) => turns.length);
    tasks.sort((a, b) => order(a.turns[0]!.since, b.turns[0]!.since));
    return new Map(tasks.map(({ id, turns }) => [id, new Set(turns.flatMap(({ wrote }) => [...wrote]))]));
  }

  /** 그 번호의 서브에이전트가 지금 맡고 있는 태스크. */
  taskOf(agent: string, ids: string[]): string | undefined {
    this.read();
    return this.threads.get(agent)?.task(ids);
  }

  /** 리드가 직접 고친 파일. */
  own(): ReadonlySet<string> {
    this.read();
    return this.mine;
  }

  /** 그 태스크를 한 동안들을 시작한 순서로. */
  private turns(task: string) {
    return [...this.threads.values()].flatMap((thread) => thread.of(task)).sort((a, b) => order(a.since, b.since));
  }

  private read(): void {
    for (const line of this.lines.read()) {
      const { type, item, thread_id: lead } = parsed(line) ?? {};
      if (type === "thread.started" && !this.threads.has(lead)) this.threads.set(lead, new Thread(this.home, lead, undefined, this.folders, true));
      if (type === "item.completed" && item?.type === "file_change" && item.status !== "failed") for (const { path } of item.changes ?? []) this.mine.add(physical(resolve(this.cwd, path)));
      if (type === "item.completed" && item?.type === "command_execution") for (const { at } of ranIn(unwrapped(item.command ?? ""), this.cwd, this.folders).writes ?? []) this.mine.add(at);
      if (item?.type !== "collab_tool_call" || item.tool !== "spawn_agent") continue;
      for (const id of (item.receiver_thread_ids ?? []) as string[]) {
        if (!this.threads.has(id)) this.threads.set(id, new Thread(this.home, id, taskIn(item.prompt), this.folders));
      }
    }
    for (const thread of this.threads.values()) thread.read();
  }
}
