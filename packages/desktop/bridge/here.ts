/** 창 하나가 보고 있는 일. 목록은 백본의 것(backbone.ts)을 그대로 보이고, 지도는 map이, 폴더의 내용은 results가 새로 적는다. */
import { Store, type MapData } from "@mshr/core";
import { amendWork, isLoose, newWorkId, placeOfWork, placesOf, saveWork, workDir, type Project, type Work } from "@mshr/project";
import { base, projectLabels } from "../../ui/app/format.js";
import type { RunItem } from "../../ui/src/contract.js";
import type { Backbone } from "./backbone.js";
import { Records, type Viewed } from "./entities/agent/records.js";
import type { Folders } from "./entities/agent/steps.js";
import { eventsOf } from "./entities/lead/lead-file.js";
import type { Lead } from "./entities/lead/leads.js";
import type { Clashes } from "./entities/work/clashes.js";
import type { Trees } from "./entities/work/folders.js";
import { homeOf, leadOf, runOf, workOf, type Place } from "./entities/work/place.js";
import { whereIs, type Whereabouts } from "./entities/work/state.js";
import { nameOf } from "./entities/work/title.js";
import { say } from "./lib/words.js";

export interface Labeled { path: string; label: string }
export const labeled = (paths: string[]): Labeled[] => projectLabels(paths).map((label, i) => ({ path: paths[i]!, label }));

const NOWHERE: Place = { cwd: "", graph: "" };

export class Here {
  /** 에이전트가 써 두고 사용자가 아직 저장하지 않은 스킬 */
  drafts: { key: string; from: string | null; ready: boolean }[] = [];

  at: Place = NOWHERE;
  map: MapData | null = null;
  /** 보고 있는 일의 폴더의 지금 내용. 아직 읽지 않았으면 없다. */
  contents: Trees | undefined;

  readonly records: Records;
  constructor(private backbone: Backbone) {
    this.records = new Records(() => backbone.login.now);
  }

  get runs(): RunItem[] { return this.backbone.runs; }
  get leads(): Lead[] { return this.backbone.leads; }
  get works(): Work[] { return this.backbone.works; }
  get projects(): Project[] { return this.backbone.projects; }
  get clashes(): Clashes { return this.backbone.clashes; }

  get lead(): Lead | undefined { return leadOf(this.leads, this.at); }
  get run(): RunItem | undefined { return runOf(this.runs, this.at); }
  get work(): Work | undefined { return workOf(this.works, this.at); }

  /** 지금 보는 일이 속한 곳: 프로젝트, 없으면 폴더 */
  get home(): { id?: string; name: string } | undefined {
    if (!this.at.cwd) return undefined;
    const project = homeOf(this.at, this.works, this.projects);
    if (project) return { id: project.id, name: project.name };
    return this.work && isLoose(this.work) ? undefined : { name: base(this.at.cwd) };
  }

  /** 보던 일이 지워졌다. */
  leave(): void {
    [this.at, this.map] = [NOWHERE, null];
  }

  runOf = (lead: Lead) => this.backbone.runOf(lead);
  isOver = (lead: Lead) => this.backbone.isOver(lead);
  isDraftOf = (lead: Lead, draft: Here["drafts"][number]) => draft.from === placeOfWork(lead).graph;
  /** 이 일이 쓰고 사용자가 아직 읽지 않은 스킬. */
  draftOf = (lead: Lead) => this.drafts.find((draft) => draft.ready && this.isDraftOf(lead, draft))?.key;

  /** 보고 있는 일의 이름. 브랜치와 커밋, 저장할 폴더의 이름이 된다. */
  title = (lead: Lead) => nameOf(lead, this.map?.title);
  /** 보고 있는 일에서 따로 고친 것이 지금 어디에 있는가. */
  where = (lead: Lead): Whereabouts | undefined => whereIs(lead, this.contents);
  /** 고친 것이 지금 있는 폴더들. */
  get folders(): string[] {
    const { lead, at } = this;
    if (!lead) return at.cwd ? [at.cwd] : [];
    return this.where(lead)?.at === "folder" || lead.trees?.some(({ gone }) => gone) ? lead.folders : placesOf(lead);
  }

  /** 에이전트의 기록을 찾는 법. 아직 지도가 없으면 undefined. */
  get viewed(): Viewed | undefined {
    const { map, lead, at } = this;
    return map ? {
      store: new Store(at.cwd, map.graph ?? null), plan: map.planId ?? map.startedAt, past: !!map.past,
      folders: lead ? this.foldersOf(lead) : [{ path: at.cwd, label: "" }], ...(lead ? { lead: { agent: lead.agent, events: eventsOf(lead.id) } } : {}),
    } : undefined;
  }

  /** 에이전트가 쓴 파일의 자리를 짧게 부르는 법. 폴더가 여럿이면 이름을 앞에 붙인다. 작업의 기록은 저장소에 둘 때와 같게 부른다. */
  private foldersOf = (lead: Lead): Folders => [
    ...labeled(lead.folders).map(({ label }, i, { length }) => ({ path: placesOf(lead)[i]!, label: length > 1 ? label : "" })),
    { path: workDir(lead.id), label: ".mshr" },
    ...(lead.context ? [{ path: lead.context.dir, label: say("Context") }] : []),
  ];

  /** 이 자리의 작업. 앱 밖에서 만든 지도면 저장소에 그대로 두고, 그 자리를 가리키는 작업을 만든다. */
  workAt(place: Place, project?: string): Work {
    const known = workOf(this.works, place);
    if (known) return (project && amendWork(known.id, { project })) || known;
    const run = this.runs.find((run) => run.cwd === place.cwd && run.graph === place.graph);
    return saveWork({ id: newWorkId(), ...(project ? { project } : {}), folders: [place.cwd], text: run?.title ?? "", at: run ? Date.parse(run.startedAt) : Date.now(), graph: { root: place.cwd, name: place.graph } });
  }
}
