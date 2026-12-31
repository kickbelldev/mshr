/**
 * 스킬. 전역 스킬은 설정 화면에서, 프로젝트의 스킬은 프로젝트 화면에서 보고, 고치고, 새로 만든다. 원본은 공통 자리(.agents/skills)에 한 벌만 둔다.
 * 찾고 옮기는 규칙은 msh skills와 같은 @mshr/project의 것이다(skill-places.ts, skill-moves.ts). 여기서는 화면에 보일 글로 바꾸고,
 * 사용자가 본 그대로만 바뀌게 마지막으로 보인 것을 기억한다.
 */
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { bodyOf, physical, projectRoot, skillContents, type SkillContents } from "@mshr/core";
import { amendSkill, checkDraft, discardDraft, editable, gather, gatherPlan, listDrafts, listProjects, managedSkills, personalHome, pickSkill, projectHome, projectPicks, removeSkill, repoHome, saveDraft, skillsIn, writeSkill, type PlaceName, type Project, type Skill, type SkillHome } from "@mshr/project";
import { locale } from "../../../../ui/app/words.js";
import type { AgentName } from "../../entities/agent/agents.js";
import { blocksOf, relinked, type Block } from "../../lib/blocks.js";
import { tilde } from "../../lib/env.js";
import { fromCore, say } from "../../lib/words.js";

/** 목록의 한 줄. 쓰이는 순서대로 온다: 프로젝트의 것, 저장소의 것, 전역. */
interface Row {
  key: string;
  /** 노드의 skills에 적는 이름. */
  name: string;
  about: string;
  /** 어디 것인지. */
  note: string;
  /** 설정 화면에서 함께 묶일 것의 제목. */
  group: string;
  /** 이 앱만 쓰는 것이면 그 앱. */
  app: AgentName | null;
  /** 이 프로젝트들의 화면에 보인다: 그 프로젝트의 것이거나, 그 프로젝트의 폴더에 있는 것. 비어 있으면 설정 화면에 보인다. */
  at: string[];
  /** 이 스킬을 골라 둔 프로젝트. 그 프로젝트의 새 일마다 챙겨 준다. */
  picked: string[];
  /** 프로젝트에만 있는 스킬이라 고를 것이 없다. */
  own: boolean;
  /** 이 폴더에서 시작하는 일에만 쓸 수 있다. 없으면 어디서나. */
  only: string[] | null;
  /** 앱에서 고치고 지울 수 있다. */
  mine: boolean;
  /** 모든 에이전트가 쓰지는 못한다. choose: 내용이 서로 달라 남길 것을 골라야 한다. */
  loose: "gather" | "choose" | null;
}
interface DraftRow { key: string; name: string; about: string; note: string; ready: boolean; from: string | null; at: string[] }
export interface Shelf {
  drafts: DraftRow[];
  skills: Row[];
  /** 새 스킬을 둘 수 있는 곳. at은 Row와 같다. */
  homes: { key: string; label: string; about: string; at: string[] }[];
}

/** 펼쳐 읽는 스킬. text: SKILL.md 그대로. 초안은 이것을 보인다. page: 머리를 뺀 안내. body: 고칠 글. */
export interface Reading { key: string; facts: string; notes: string[]; path: string; text: string; home: string | null; about: string; body: string; page: Block[] }

/** 모으면 무엇이 바뀌는지. 아직 아무것도 옮기지 않았다. */
export interface Gathering {
  items: { key: string; name: string; steps: string[]; notes: string[]; versions: { place: PlaceName; label: string; facts: string; keep: boolean; text: string }[] }[];
  left: string[];
  /** 지금 모을 수 있는 수. */
  ready: number;
}

const MAX_TEXT = 40_000;
const many = (names: string[], max = 4) => (names.length > max ? say("{names} and {n} more", { names: names.slice(0, max).join(", "), n: names.length - max }) : names.join(", "));
const files = (n: number) => n === 1 ? say("{n} file", { n }) : say("{n} files", { n });
const both = (names: string[]) => names.join(say(" and "));
const capital = (text: string) => text.replace(/^[a-z]/, (first) => first.toUpperCase());
/** SKILL.md 그대로. 꾸며서 보이면 숨은 주석처럼 에이전트만 읽는 글이 가려진다. */
const shown = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n${say("({n} more characters are not shown here)", { n: text.length - MAX_TEXT })}` : text.trimEnd());
const factsOf = ({ files: all, scripts }: SkillContents) => `${files(all.length)}. ${scripts.length ? say("An agent could run {files}", { files: many(scripts) }) : say("No scripts")}`;
const notesOf = ({ hidden, text }: SkillContents, moved = false) => [
  ...(hidden.length ? [say("Has characters that do not show on screen but an agent reads: {characters}", { characters: many(hidden) })] : []),
  ...(moved && /\$\{?(CLAUDE_)?PLUGIN_ROOT/.test(text) ? [say("Uses other files of its plugin, which a task does not get")] : []),
];

const appOf = (place: PlaceName) => place === "shared" ? say("The shared place") : place === "codex" ? "Codex" : "Claude Code";
/** 누가 쓰는지, 왜 모두가 쓰지 못하는지. */
function groupOf({ state, places }: Skill): string {
  if (state === "shared" || state === "linked") return say("Every agent");
  const apps = places.filter((p) => p.kind === "own" || p.place === "shared").map((p) => appOf(p.place));
  if (state === "unlinked") return say("Claude Code does not see it");
  if (state === "differs") return say("{apps} have different versions", { apps: both(apps) });
  return apps.length > 1 ? say("{apps} each have a copy", { apps: both(apps) }) : say("Only {app}", { app: apps[0]! });
}

/** 한 앱의 자리에만 있으면 그 앱. */
const appOnly = ({ state, places }: Skill): AgentName | null => {
  const own = places.filter((p) => p.kind === "own");
  return state === "scattered" && own.length === 1 && own[0]!.place !== "shared" ? (own[0]!.place === "codex" ? "codex" : "claude") : null;
};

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
    const rootOf = (folder: string) => physical(projectRoot(folder) ?? folder);
    const roots = [...new Set([...folders, ...this.projects.flatMap((p) => p.folders)].map(rootOf))].filter((root) => root !== physical(homedir()));
    const having = new Map(roots.map((root) => [root, this.projects.filter((p) => p.folders.some((folder) => rootOf(folder) === root))]));
    const personal = personalHome();
    this.homes = new Map([...this.projects.map(projectHome), ...roots.map(repoHome), personal].map((home) => [home.dir, home]));
    this.found = new Map();

    const picks = this.projects.map((project) => ({ id: project.id, names: new Set(projectPicks(project)) }));
    const rowOf = (key: string, skill: Skill, group: string, home: SkillHome | undefined, at: { project?: Project; root?: string } = {}): Row => {
      this.found.set(key, skill);
      const around = at.root ? having.get(at.root)! : at.project ? [at.project] : [];
      return {
        key, name: skill.name, about: skill.description, group, app: appOnly(skill), own: !!at.project,
        note: skill.state === "linked" ? say("A link to another folder") : at.root ? say("From the {folder} folder", { folder: basename(at.root) }) : "",
        at: around.map((p) => p.id), picked: at.project ? [] : picks.filter(({ names }) => names.has(skill.name)).map(({ id }) => id),
        only: at.root ? [at.root, ...around.flatMap((p) => p.folders)] : at.project ? at.project.folders : null,
        mine: !!home && !!editable(home, skill.name),
        loose: skill.state === "differs" ? "choose" : skill.state === "scattered" || skill.state === "unlinked" ? "gather" : null,
      };
    };
    const rowsOf = (home: SkillHome, group: (skill: Skill) => string, at?: { project?: Project; root?: string }) => skillsIn(home).map((skill) => rowOf(keyOf(home.dir, skill.name), skill, group(skill), home, at));

    const mine = rowsOf(personal, groupOf);
    const every = say("Every agent");
    // 플러그인은 폴더마다 다르게 켤 수 있다. 어디서나 켜진 것이 먼저다.
    const managed = [homedir(), ...roots].flatMap((root) => managedSkills(root).flatMap((skill) => {
      const key = keyOf("managed", skill.name);
      return this.found.has(key) ? [] : [rowOf(key, skill, skill.label === "anthropic-skills" ? say("Your Claude account") : say("{plugin} plugin", { plugin: skill.label }), undefined, root === homedir() ? {} : { root })];
    }));
    const skills = [
      ...this.projects.flatMap((project) => rowsOf(projectHome(project), () => project.name, { project })),
      ...roots.flatMap((root) => rowsOf(repoHome(root), () => repoHome(root).label, { root })),
      ...mine.filter((row) => row.group === every), ...mine.filter((row) => row.group !== every).sort((a, b) => Number(a.loose === "choose") - Number(b.loose === "choose") || a.group.localeCompare(b.group)), ...managed,
    ];

    const drafts = roots.flatMap((root) => listDrafts(root).map((draft): DraftRow => ({
      key: `${DRAFT}${keyOf(root, draft.name)}`, name: draft.name, about: draft.description, ready: draft.problems.length === 0, from: draft.from ?? null, at: having.get(root)!.map((p) => p.id),
      note: draft.problems.length ? say("Not ready: {problems}", { problems: draft.problems.map(fromCore).join("; ") }) : say("Written by an agent in {folder}", { folder: tilde(root) }),
    })));
    const homes = [
      ...this.projects.map((p) => ({ key: projectHome(p).dir, label: p.name, about: say("every work in this project"), at: [p.id] })),
      { key: personal.dir, label: say("Global"), about: say("work in every project"), at: [] },
      ...roots.map((root) => ({ key: repoHome(root).dir, label: repoHome(root).label, about: say("only this folder, and it can be committed with it"), at: having.get(root)!.map((p) => p.id) })),
    ];
    return { drafts, skills, homes };
  }

  private draftOf(key: string): { root: string; name: string } {
    const [root, name] = key.slice(DRAFT.length).split(SEP) as [string, string];
    return { root, name };
  }

  open(key: string): Reading {
    if (key.startsWith(DRAFT)) {
      const { root, name } = this.draftOf(key);
      const draft = checkDraft(root, name);
      if (!draft.digest) throw new Error(draft.problems.map(fromCore).join("; "));
      this.read.set(key, draft.digest);
      const project = this.projects.find((p) => p.folders.includes(root));
      return { key, facts: factsOf(draft as SkillContents), notes: notesOf(draft as SkillContents), path: draft.dir, text: shown(draft.text!), home: project ? projectHome(project).dir : personalHome().dir, about: draft.description, body: "", page: [] };
    }
    const skill = this.found.get(key);
    if (!skill) throw new Error(say("This skill is no longer there."));
    const contents = skillContents(skill.dir);
    this.read.set(key, contents.digest);
    return { key, facts: factsOf(contents), notes: notesOf(contents, skill.state === "managed"), path: skill.dir, text: shown(contents.text), home: null, about: skill.description, body: bodyOf(contents.text), page: relinked(blocksOf(bodyOf(contents.text)), () => ({})) };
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
          key, name, steps: plan.steps.map((step) => tilde(capital(fromCore(step)))), notes: plan.notes.map((note) => capital(fromCore(note))),
          versions: plan.versions.length < 2 ? [] : plan.versions.map((v) => ({
            place: v.places[0]!, label: both(v.places.map(appOf)), facts: say("{files}, changed {time}", { files: files(v.files), time: new Date(v.changedAt).toLocaleString(locale ?? "en", { dateStyle: "medium", timeStyle: "short" }) }),
            keep: !!plan.keep && v.places.includes(plan.keep), text: shown(skillContents(v.dirs[0]!).text),
          })),
        }];
      } catch (e) {
        left.push(tilde(`${name}: ${fromCore((e as Error).message)}`));
        return [];
      }
    });
    return { items: looked, left, ready: this.plan.length };
  }

  /** 마지막으로 보인 대로 모은다. */
  gather(): string {
    const plan = this.plan;
    if (plan.length === 0) throw new Error(say("Look at it again first."));
    this.plan = [];
    const backups = new Set<string>();
    for (const { key, code, keep } of plan) {
      const [dir, name] = key.split(SEP) as [string, string];
      const { backup } = gather(this.homes.get(dir)!, name, code, keep);
      if (backup) backups.add(backup);
    }
    const done = plan.length === 1 ? say("Gathered {n} skill.", { n: 1 }) : say("Gathered {n} skills.", { n: plan.length });
    return backups.size ? `${done} ${say("What was replaced is in {folder}", { folder: tilde(backups.size === 1 ? [...backups][0]! : dirname([...backups][0]!)) })}` : done;
  }

  private home(key: string): SkillHome {
    const home = this.homes.get(key);
    if (!home) throw new Error(say("That place is no longer there. Choose again."));
    return home;
  }

  write(home: string, skill: { name: string; about: string; text: string }): void {
    writeSkill(this.home(home), { name: skill.name.trim(), description: skill.about, body: skill.text });
  }

  /** 사용자가 읽은 그 내용일 때만 고치거나 지운다. */
  private asRead(key: string): { home: SkillHome; name: string; digest: string } {
    const [dir, name] = key.split(SEP) as [string, string];
    const digest = this.read.get(key);
    if (!digest) throw new Error(say("Read it first."));
    return { home: this.home(dir), name, digest };
  }

  amend(key: string, said: { about: string; text: string }): void {
    const { home, name, digest } = this.asRead(key);
    amendSkill(home, name, digest, { description: said.about, body: said.text });
  }

  scrap(key: string): string {
    const { home, name, digest } = this.asRead(key);
    const folder = tilde(removeSkill(home, name, digest));
    this.read.delete(key);
    if (home.scope === "personal") for (const project of listProjects()) if (projectPicks(project).includes(name)) pickSkill(project, name, false);
    return say("Moved to {folder}", { folder });
  }

  /** 사용자가 읽은 그 내용만 저장한다. */
  save(key: string, home: string): void {
    const { root, name } = this.draftOf(key);
    const digest = this.read.get(key);
    if (!digest) throw new Error(say("Read it first."));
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
