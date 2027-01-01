/** 태스크가 한 일이 어디에 적혀 있는지 고르고, 읽던 자리를 기억해 새로 생긴 것만 읽는다. */
import { existsSync } from "node:fs";
import { Store, type MapNode } from "@mshr/core";
import { codexHome, type AgentName } from "./agents.js";
import { ClaudeLead, ClaudeRun } from "./claude-steps.js";
import { CodexLead } from "./codex-steps.js";
import type { Folders, Step, Wrote } from "./steps.js";

/** 태스크 하나가 한 일이 적힌 것. */
export interface Recorded {
  /** 명령이나 헤드리스 에이전트가 찍은 글이 있는 파일 */
  log?: string;
  /** 맡은 에이전트가 한 일 */
  steps?: Step[];
  /** 앱에서 맡긴 일이면 그 리드 */
  lead?: AgentName;
  /** 다음 계획으로 바뀐 지난 실행인가 */
  past?: boolean;
}

/** 보고 있는 작업. plan: 지금 계획의 이름. lead: 앱에서 맡긴 일이면 그 리드와 리드가 찍은 기록. */
export interface Viewed { store: Store; plan: string; past: boolean; folders: Folders; lead?: { agent: AgentName; events: string } }

export class Records {
  private leads = new Map<string, ClaudeLead | CodexLead>();
  private runs = new Map<string, { attempt: string; of: ClaudeRun }>();

  /** env: 에이전트를 띄운 환경. Codex가 기록을 두는 곳이 여기에 있다. */
  constructor(private env: () => NodeJS.ProcessEnv) {}

  of(node: MapNode, { store, plan, past, folders, lead }: Viewed): Recorded {
    // 다음 계획이 같은 자리에 쓰므로 지난 실행의 로그는 남지 않는다.
    if (past) return { past };
    const base = { log: store.outputLog(node.id), lead: lead?.agent };
    if (node.kind !== "agent") return base;
    const last = node.segments.findLast((segment) => segment.kind !== "wait");
    return { ...base, steps: last?.kind === "run" ? this.run(node.id, `${plan}/${last.start}`, store, folders)?.read() : lead && this.lead(lead, folders).of(node.id) };
  }

  /** 태스크마다 고친 파일. msh가 띄운 에이전트의 것은 마지막 실행에서 고친 것뿐이다. */
  wrote(nodes: MapNode[], { store, plan, past, folders, lead }: Viewed): Wrote {
    const all = new Map(lead && this.lead(lead, folders).wrote(nodes.map((node) => node.id)));
    for (const node of past ? [] : nodes) {
      const last = node.segments.findLast((segment) => segment.kind !== "wait");
      const run = node.kind === "agent" && last?.kind === "run" ? this.run(node.id, `${plan}/${last.start}`, store, folders) : undefined;
      if (run) all.set(node.id, new Set([...all.get(node.id) ?? [], ...run.wrote()]));
    }
    return all;
  }

  /** 리드의 서브에이전트가 지금 맡고 있는 태스크. 리드가 직접 한 것이거나 어느 태스크인지 모르면 undefined. */
  taskOf(agent: string, ids: string[], { lead, folders }: Viewed): string | undefined {
    return lead && this.lead(lead, folders).taskOf(agent, ids);
  }

  /** 이 일의 에이전트가 고친 모든 파일. 리드가 태스크 밖에서 고친 것까지. */
  all(nodes: MapNode[], viewed: Viewed): ReadonlySet<string> {
    return new Set([...[...this.wrote(nodes, viewed).values()].flatMap((paths) => [...paths]), ...(viewed.lead ? this.lead(viewed.lead, viewed.folders).own() : [])]);
  }

  private run(id: string, attempt: string, store: Store, folders: Folders) {
    const path = store.stepsPath(id);
    if (!existsSync(path)) return undefined;
    // 다시 돌면 기록을 처음부터 새로 쓴다.
    let run = this.runs.get(path);
    if (run?.attempt !== attempt) this.runs.set(path, (run = { attempt, of: new ClaudeRun(path, folders) }));
    return run.of;
  }

  private lead({ agent, events }: NonNullable<Viewed["lead"]>, folders: Folders) {
    let lead = this.leads.get(events);
    if (!lead) this.leads.set(events, (lead = agent === "codex" ? new CodexLead(events, codexHome(this.env()), folders) : new ClaudeLead(events, folders)));
    return lead;
  }
}
