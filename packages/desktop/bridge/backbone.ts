/**
 * 창이 없어도 있는 것: 이 컴퓨터의 작업과 프로젝트를 마지막으로 읽은 대로, 그리고 에이전트를 부리는 손(crew).
 * 백본에 하나뿐이고, 붙어 있는 창들이 함께 본다. 창마다 다른 것(보고 있는 일 등)은 here.ts에 있다.
 */
import { listProjects, listWorks, placeOfWork, type Project, type Work } from "@mshr/project";
import { MAP_RUNS_TOOL, type MapResult, type RunItem } from "../../ui/src/contract.js";
import { Agents } from "./entities/agent/installed.js";
import { Services } from "./entities/agent/services.js";
import { WORKS_MAX, type Lead, type Leads } from "./entities/lead/leads.js";
import { Clashes } from "./entities/work/clashes.js";
import { runOf } from "./entities/work/place.js";
import { isBusy, isOver } from "./entities/work/state.js";
import type { Login } from "./lib/env.js";

export class Backbone {
  runs: RunItem[] = [];
  leads: Lead[] = [];
  works: Work[] = [];
  projects: Project[] = [];
  readonly clashes = new Clashes();
  /** 창을 새로 열 때마다 다시 묻지 않게 여기에 둔다. */
  readonly agents: Agents;
  readonly services: Services;
  /** 방금 끝난 일에 할 것. main.ts가 잇는다. */
  finished: (id: string) => Promise<void> = async () => {};
  /** 목록을 새로 읽었다. 사용자를 부를 일이 생겼는지 본다. main.ts가 잇는다. */
  renewed: () => void = () => {};

  /** call: msh mcp의 도구 하나를 부른다. */
  constructor(readonly crew: Leads, readonly login: Login, readonly call: (name: string, args: object) => Promise<unknown>) {
    this.agents = new Agents(login.ready);
    this.services = new Services(login.ready);
  }

  runOf = (lead: Lead) => runOf(this.runs, placeOfWork(lead));
  isOver = (lead: Lead) => isOver(lead, this.runOf(lead));
  /** 에이전트가 돌고 있어, 끝나면 할 일(적어 둔 말 전하기, 바로 반영)이 생길 수 있다. */
  get isWorking(): boolean {
    return this.leads.some((lead) => isBusy(lead, this.runOf(lead)));
  }

  /** 끝내지 못한 리드를 끝내고, 적어 둔 말을 전하고, 실행과 작업과 리드를 다시 읽고, 그 사이 끝난 일을 거둔다. */
  async read(): Promise<void> {
    await this.crew.sweep().catch(() => {});
    await this.crew.deliver().catch(() => {});
    const runs = ((await this.call(MAP_RUNS_TOOL, {})) as MapResult).structuredContent?.runs;
    // 읽지 못했으면 지난 목록을 그대로 둔다.
    this.runs = runs ?? this.runs;
    this.projects = listProjects();
    this.load();
    let ended = false;
    for (const lead of this.leads) if (this.isOver(lead) && await this.crew.settle(lead.id)) {
      ended = true;
      await this.finished(lead.id);
    }
    if (ended) this.load();
    // 실행을 읽지 못했으면 있던 일이 빠져 보인다.
    if (runs) this.renewed();
  }

  private load(): void {
    this.works = listWorks(WORKS_MAX);
    this.leads = this.crew.list(this.works);
  }
}
