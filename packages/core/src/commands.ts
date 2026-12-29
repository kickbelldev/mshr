import type { AgentTask } from "./agent.js";
import { shellQuote } from "./terminal.js";

export class InvalidGraphNameError extends Error {
  constructor(name: string) {
    super(`invalid graph name "${name}": must be a single name without path separators (/ or \\), "." or ".."`);
    this.name = "InvalidGraphNameError";
  }
}

export function assertValidGraphName(name: string): string {
  if (
    name.trim() === "" ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    /\p{Cc}/u.test(name)
  ) {
    throw new InvalidGraphNameError(name);
  }
  return name;
}

/** 이름 있는 그래프의 상태는 .mshr/graphs/<name>/ 에 따로 둔다 (MSHR_GRAPH 또는 msh -g). */
export function graphName(): string | undefined {
  const g = process.env.MSHR_GRAPH;
  return g && g !== "main" ? assertValidGraphName(g) : undefined;
}

/**
 * 안내 명령을 만들 때만 그래프를 붙인다. 인자와 사용자 텍스트는 그대로 둔다.
 * root를 주면 -C로 프로젝트를 박아 둔다: 다른 폴더나 다른 환경(서브에이전트 등)에서 불러도 이 프로젝트·그래프를 가리키게.
 */
export function mshCommand(args = "", graph = graphName(), root?: string): string {
  const prefix = ["msh", ...(root ? [`-C ${shellQuote(root)}`] : []), ...(graph ? [`-g ${shellQuote(graph)}`] : [])].join(" ");
  return args ? `${prefix} ${args}` : prefix;
}

export interface FinishTarget {
  /** 이 프로젝트 루트. 주면 명령에 -C와 그래프(기본 그래프도 main으로)를 박아 둔다. */
  root?: string;
  /** root를 줄 때 그래프 이름 (없으면 main). */
  graph?: string;
  /** 부르는 쪽이 MSHR_ROOT와 MSHR_GRAPH를 받는다 (헤드리스 러너). 명령에 대상을 적지 않아, 러너가 "msh ask"처럼 앞부분만으로 허용할 수 있다. */
  inherited?: true;
  /** 결과(JSON)를 쓸 파일. 없으면 자리 표시(result.json). */
  resultPath?: string;
  /** 끝내면서 다음 작업을 받을 수 있는 서브에이전트. */
  next?: boolean;
}

/** 일하는 도중 리드와 다른 작업에게 말하는 명령 (talk.ts). 배정을 쥔 쪽에게만 나온다. */
export interface TalkCommands {
  ask: string;
  askUser: string;
  tell: string;
  inbox: string;
  handBack: string;
}

/**
 * leadSleeps: 리드가 이 작업자가 끝나야 깨어나는 클라이언트. 기다리면 서로 멈추므로, 리드나 사용자에게 물을 때는 작업을 돌려놓게 한다.
 */
export function talkCommands(task: Pick<AgentTask, "id" | "claim">, target: FinishTarget = {}, leadSleeps = false): TalkCommands | null {
  if (!task.claim) return null;
  const cmd = (args: string) => (target.inherited ? mshCommand(args, "") : target.root ? mshCommand(args, target.graph ?? "main", target.root) : mshCommand(args));
  const claim = `--claim ${task.claim}`;
  const wait = leadSleeps ? "--hand-back" : "--wait";
  return {
    ask: cmd(`ask lead "..." ${claim} ${wait}`),
    askUser: cmd(`ask user "..." --context "..." --option "..." --option "..." --recommend 1 ${claim} ${wait}`),
    tell: cmd(`tell lead "..." ${claim}`),
    inbox: cmd(`inbox ${claim}`),
    handBack: cmd(`hand-back ${task.id} ${claim}`),
  };
}

/**
 * 배정을 끝내는 명령 (msh done / msh fail). token은 그 배정을 받은 쪽(task.claim)에게만 나온다.
 * token이 없다고 --takeover로 바꿔 주지 않는다: takeover는 쥔 쪽 배정을 끝내는 별개의 결정이라 따로 표시한다.
 * 리드에게 보이는 안내(msh next)와 서브에이전트 프롬프트(client.ts)가 이 하나를 쓴다.
 */
export function finishCommands(task: Pick<AgentTask, "id" | "claim" | "result">, target: FinishTarget = {}): { done: string; fail: string } | null {
  if (!task.claim) return null;
  const cmd = (args: string) => (target.root ? mshCommand(args, target.graph ?? "main", target.root) : mshCommand(args));
  const result = task.result ? ` --result-file ${shellQuote(target.resultPath ?? "result.json")}` : "";
  return {
    done: cmd(`done ${task.id} --claim ${task.claim} --summary "..."${result}${target.next ? " --next" : ""}`),
    fail: cmd(`fail ${task.id} --claim ${task.claim} --reason "..."`),
  };
}
