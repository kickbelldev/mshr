/**
 * 스킬 화면. 원본은 공통 자리(.agents/skills)에 한 벌만 두고, 이 화면에서 어디에 무엇이 있는지 보고, 흩어진 것을 모으고, 새로 만든다.
 * 찾고 옮기는 규칙은 msh skills와 같은 core의 것이다(skill-places.ts, skill-moves.ts). 여기서는 화면에 보일 글로 바꾸고,
 * 사용자가 본 그대로만 바뀌게 마지막으로 보인 것을 기억한다.
 */
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  checkDraft, discardDraft, gather, gatherPlan, listDrafts, listProjects, managedSkills, personalHome, physical, pickSkill, projectHome, projectPicks, projectRoot, repoHome, saveDraft, skillContents,
  skillsIn, writeSkill, type PlaceName, type Project, type Skill, type SkillContents, type SkillHome,
} from "@mshr/core";

/** 목록의 한 줄. */
interface Row {
  key: string;
  /** 노드의 skills에 적는 이름. */
  name: string;
  about: string;
  /** 어디 것인지, 누구에게 보이지 않는지. */
  note: string;
  /** 이 폴더에서 하는 일에만 쓸 수 있다. 없으면 어디서나. */
  only: string[] | null;
  /** 이 스킬을 넣어 둔 프로젝트. */
  projects: string[];
  /** 요청할 때 처음부터 골라 두는 폴더: 이 스킬을 넣어 둔 프로젝트의 폴더. */
  chosen: string[];
  /** 프로젝트에만 있는 스킬이라 넣고 뺄 것이 없다. */
  own: boolean;
}
/** hint: 비어 있어도 보이는 묶음에 적을 말. */
interface Group { title: string; where: string; rows: Row[]; hint?: string }
interface DraftRow { key: string; name: string; about: string; note: string; ready: boolean; from: string | null }
export interface Shelf {
  drafts: DraftRow[];
  /** 공통 자리에 모이지 않은 것. choose: 내용이 서로 달라 남길 것을 골라야 한다. */
  loose: (Row & { choose: boolean })[];
  groups: Group[];
  projects: { id: string; name: string }[];
  /** 새 스킬을 둘 수 있는 곳. 앞의 것이 기본이다. */
  homes: { key: string; label: string; about: string }[];
}

/** 펼쳐 읽는 스킬. */
export interface Reading { key: string; facts: string; notes: string[]; path: string; text: string; home: string | null }

/** 모으면 무엇이 바뀌는지. 아직 아무것도 옮기지 않았다. */
export interface Gathering {
  items: { key: string; name: string; steps: string[]; notes: string[]; versions: { place: PlaceName; label: string; facts: string; keep: boolean; text: string }[] }[];
  left: string[];
  /** 지금 모을 수 있는 수. */
  ready: number;
}

const MAX_TEXT = 40_000;
const tilde = (text: string) => text.replaceAll(homedir(), "~");
const many = (names: string[], max = 4) => (names.length > max ? `${names.slice(0, max).join(", ")} and ${names.length - max} more` : names.join(", "));
const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
/** SKILL.md 그대로. 꾸며서 보이면 숨은 주석처럼 에이전트만 읽는 글이 가려진다. */
const shown = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n(${text.length - MAX_TEXT} more characters are not shown here)` : text.trimEnd());
const factsOf = ({ files: all, scripts }: SkillContents) => `${files(all.length)}. ${scripts.length ? `An agent could run ${many(scripts)}` : "No scripts"}`;
const notesOf = ({ hidden, text }: SkillContents, moved = false) => [
  ...(hidden.length ? [`Has characters that do not show on screen but an agent reads: ${many(hidden)}`] : []),
  ...(moved && /\$\{?(CLAUDE_)?PLUGIN_ROOT/.test(text) ? ["Uses other files of its plugin, which a task does not get"] : []),
];

const APP: Record<PlaceName, string> = { shared: "The shared place", "claude-code": "Claude Code", codex: "Codex" };
function looseNote({ state, places }: Skill): string {
  const apps = places.filter((p) => p.kind === "own" || p.place === "shared").map((p) => APP[p.place]);
  if (state === "unlinked") return "Claude Code does not see it";
  if (state === "differs") return `${apps.join(" and ")} have different versions`;
  return apps.length > 1 ? `${apps.join(" and ")} each have a copy` : `Only in ${apps[0]}'s own folder`;
}

const SEP = "\0";
const keyOf = (home: string, name: string) => `${home}${SEP}${name}`;
const DRAFT = "draft:";

export class Skills {
  private homes = new Map<string, SkillHome>();
  private projects: Project[] = [];
  private found = new Map<string, Skill>();
  /** 마지막으로 보인 것. 사용자가 본 그대로만 바꾼다. */
  private plan: { key: string; code: string; keep: PlaceName }[] = [];
  private read = new Map<string, string>();

  /** folders: 앱이 아는 폴더. 프로젝트에 등록한 폴더는 따로 더한다. */
  shelf(folders: string[]): Shelf {
    this.projects = listProjects();
    const roots = [...new Set([...folders, ...this.projects.flatMap((p) => p.folders)].map((folder) => physical(projectRoot(folder) ?? folder)))].filter((root) => root !== physical(homedir()));
    const personal = personalHome();
    const places: { home: SkillHome; project?: Project; root?: string }[] = [
      ...this.projects.map((project) => ({ home: projectHome(project), project })), ...roots.map((root) => ({ home: repoHome(root), root })), { home: personal },
    ];
    this.homes = new Map(places.map(({ home }) => [home.dir, home]));
    this.found = new Map();

    const picks = new Map(this.projects.map((project) => [project.id, new Set(projectPicks(project))]));
    const picking = (name: string) => this.projects.filter((project) => picks.get(project.id)!.has(name));
    const rowOf = (key: string, skill: Skill, note: string, at: { project?: Project; root?: string } = {}): Row => {
      this.found.set(key, skill);
      const into = at.project ? [at.project] : picking(skill.name);
      return {
        key, name: skill.name, about: skill.description, note, own: !!at.project,
        only: at.root ? [at.root, ...this.projects.filter((p) => p.folders.includes(at.root!)).flatMap((p) => p.folders)] : at.project ? at.project.folders : null,
        projects: into.map((p) => p.id), chosen: into.flatMap((p) => p.folders),
      };
    };

    const loose: Shelf["loose"] = [];
    const rows = new Map<SkillHome, Row[]>();
    for (const { home, ...at } of places) {
      const label = home.scope === "personal" ? "Personal" : home.label;
      rows.set(home, skillsIn(home).flatMap((skill) => {
        const key = keyOf(home.dir, skill.name);
        if (skill.state === "shared" || skill.state === "linked") return [rowOf(key, skill, skill.state === "linked" ? "A link to another folder" : "", at)];
        loose.push({ ...rowOf(key, skill, `${label}. ${looseNote(skill)}`, at), choose: skill.state === "differs" });
        return [];
      }));
    }
    const managed = new Map<string, Row[]>();
    // 플러그인은 폴더마다 다르게 켤 수 있다. 어디서나 켜진 것이 먼저다.
    for (const root of [homedir(), ...roots]) {
      for (const skill of managedSkills(root)) {
        const key = keyOf("managed", skill.name);
        if (this.found.has(key)) continue;
        managed.set(skill.label, [...(managed.get(skill.label) ?? []), rowOf(key, skill, "", root === homedir() ? {} : { root })]);
      }
    }
    const everywhere = [...rows.get(personal)!, ...[...managed.values()].flat(), ...loose];
    const groups: Group[] = [
      ...places.map(({ home, project }) => ({
        title: home.scope === "personal" ? "Personal" : home.label,
        where: project ? `project, for work in ${many(project.folders.map((folder) => basename(folder))) || "its folders"}` : tilde(home.dir),
        // 프로젝트에는 넣어 둔 개인·플러그인 스킬도 함께 보인다.
        rows: [...rows.get(home)!, ...(project ? everywhere.filter((row) => row.projects.includes(project.id) && !row.own).map((row) => ({ ...row, note: row.note || "Chosen for this project. The original stays where it is" })) : [])],
        ...(project ? { hint: "Nothing here yet. Open any skill below to use it in this project, or save a new one here." } : {}),
      })),
      ...[...managed].map(([label, list]) => ({ title: label === "anthropic-skills" ? "Your Claude account" : label, where: label === "anthropic-skills" ? "kept up to date by Claude" : "plugin", rows: list })),
    ].filter((group) => group.rows.length > 0 || "hint" in group);

    const drafts = roots.flatMap((root) => listDrafts(root).map((draft): DraftRow => ({
      key: `${DRAFT}${keyOf(root, draft.name)}`, name: draft.name, about: draft.description, ready: draft.problems.length === 0, from: draft.from ?? null,
      note: draft.problems.length ? `Not ready: ${draft.problems.join("; ")}` : `Written by an agent in ${tilde(root)}`,
    })));
    const homes = [
      ...this.projects.map((p) => ({ key: projectHome(p).dir, label: p.name, about: `every folder of this project` })),
      { key: personal.dir, label: "Personal", about: "everything you do on this computer" },
      ...roots.map((root) => ({ key: repoHome(root).dir, label: repoHome(root).label, about: "only this folder, and it can be committed with it" })),
    ];
    return { drafts, loose, groups, projects: this.projects.map(({ id, name }) => ({ id, name })), homes };
  }

  private draftOf(key: string): { root: string; name: string } {
    const [root, name] = key.slice(DRAFT.length).split(SEP) as [string, string];
    return { root, name };
  }

  open(key: string): Reading {
    if (key.startsWith(DRAFT)) {
      const { root, name } = this.draftOf(key);
      const draft = checkDraft(root, name);
      if (!draft.digest) throw new Error(draft.problems.join("; "));
      this.read.set(key, draft.digest);
      const project = this.projects.find((p) => p.folders.includes(root));
      return { key, facts: factsOf(draft as SkillContents), notes: notesOf(draft as SkillContents), path: draft.dir, text: shown(draft.text!), home: project ? projectHome(project).dir : personalHome().dir };
    }
    const skill = this.found.get(key);
    if (!skill) throw new Error("This skill is no longer there.");
    const contents = skillContents(skill.dir);
    return { key, facts: factsOf(contents), notes: notesOf(contents, skill.state === "managed"), path: skill.dir, text: shown(contents.text), home: null };
  }

  /** 모으면 무엇이 어디로 가는지. 내용이 다른 것은 keep으로 남길 것을 정한다. */
  look(items: { key: string; keep: PlaceName | null }[]): Gathering {
    this.plan = [];
    const left: string[] = [];
    const looked = items.flatMap(({ key, keep }) => {
      const [dir, name] = key.split(SEP) as [string, string];
      const home = this.homes.get(dir);
      try {
        const plan = home && gatherPlan(home, name, keep ?? undefined);
        if (!plan) return [];
        if (plan.keep) this.plan.push({ key, code: plan.code, keep: plan.keep });
        return [{
          key, name, steps: plan.steps.map((step) => tilde(step[0]!.toUpperCase() + step.slice(1))), notes: plan.notes.map((note) => note[0]!.toUpperCase() + note.slice(1)),
          versions: plan.versions.length < 2 ? [] : plan.versions.map((v) => ({
            place: v.places[0]!, label: v.places.map((p) => APP[p]).join(" and "), facts: `${files(v.files)}, changed ${new Date(v.changedAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}`,
            keep: !!plan.keep && v.places.includes(plan.keep), text: shown(skillContents(v.dirs[0]!).text),
          })),
        }];
      } catch (e) {
        left.push(tilde(`${name}: ${(e as Error).message}`));
        return [];
      }
    });
    return { items: looked, left, ready: this.plan.length };
  }

  /** 마지막으로 보인 대로 모은다. */
  gather(): string {
    const plan = this.plan;
    if (plan.length === 0) throw new Error("Look at it again first.");
    this.plan = [];
    const backups = new Set<string>();
    for (const { key, code, keep } of plan) {
      const [dir, name] = key.split(SEP) as [string, string];
      const { backup } = gather(this.homes.get(dir)!, name, code, keep);
      if (backup) backups.add(backup);
    }
    return `Gathered ${plan.length === 1 ? "1 skill" : `${plan.length} skills`}.${backups.size ? ` What was replaced is in ${tilde(backups.size === 1 ? [...backups][0]! : dirname([...backups][0]!))}` : ""}`;
  }

  private home(key: string): SkillHome {
    const home = this.homes.get(key);
    if (!home) throw new Error("That place is no longer there. Choose again.");
    return home;
  }

  write(home: string, skill: { name: string; about: string; text: string }): void {
    writeSkill(this.home(home), { name: skill.name.trim(), description: skill.about, body: skill.text });
  }

  /** 사용자가 읽은 그 내용만 저장한다. */
  save(key: string, home: string): void {
    const { root, name } = this.draftOf(key);
    const digest = this.read.get(key);
    if (!digest) throw new Error("Read it first.");
    saveDraft(root, name, digest, this.home(home));
    this.read.delete(key);
  }

  discard(key: string): void {
    const { root, name } = this.draftOf(key);
    discardDraft(root, name);
  }

  pick(project: string, name: string, on: boolean): void {
    const one = listProjects().find((p) => p.id === project);
    if (one) pickSkill(one, name, on);
  }
}
