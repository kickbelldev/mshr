import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { replaceFile } from "./atomic-file.js";
import { listProjects, projectsOf, type Project } from "./projects.js";
import { aboutOf, digestOf, isSkill, SKILL_NAME, SKILL_REF, skillText } from "./skill-files.js";
import { physical } from "./store.js";

/**
 * 이 컴퓨터에 있는 스킬이 어디에 있고 누구에게 보이는가.
 *
 * 원본은 공통 자리(.agents/skills) 한 곳에 둔다. Codex와 Antigravity는 그 자리를 스스로 읽고, Claude Code는 자기 폴더(.claude/skills)만 읽으므로
 * 거기에는 링크를 둔다. 앱마다의 폴더에 따로 있는 것은 흩어진 스킬이다. 옮기는 일은 skill-moves.ts가 사용자의 확인을 받고 한다.
 */

export const SHARED = join(".agents", "skills");
export type SkillApp = "claude-code" | "codex";
export type PlaceName = "shared" | SkillApp;

/** repo: 그 저장소에서만. project: 앱에서 만든 프로젝트의 모든 저장소에서. personal: 이 사용자의 모든 일에서. */
export type SkillScope = "repo" | "project" | "personal";

/** 원본이 모이는 자리 하나와, 같은 범위의 스킬을 따로 두는 앱의 폴더. */
export interface SkillHome {
  scope: SkillScope;
  /** 화면에 쓰는 이름: 저장소 폴더의 이름, 프로젝트의 이름, ~ */
  label: string;
  /** 공통 자리. 아직 없을 수 있다. */
  dir: string;
  apps: { app: SkillApp; dir: string }[];
}

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
/** Claude Code를 쓰는 컴퓨터인가. 쓰지 않으면 링크를 만들지 않는다. */
export const usesClaude = (): boolean => existsSync(claudeHome());

export const personalHome = (): SkillHome => ({
  scope: "personal", label: "~", dir: join(homedir(), SHARED),
  apps: [{ app: "claude-code", dir: join(claudeHome(), "skills") }, { app: "codex", dir: join(codexHome(), "skills") }],
});
export const repoHome = (base: string): SkillHome => ({
  scope: "repo", label: basename(base), dir: join(base, SHARED), apps: [{ app: "claude-code", dir: join(base, ".claude", "skills") }],
});
/** 프로젝트의 스킬은 앱이 작업에 건넬 때만 쓰인다. 저장소마다 링크를 두면 이 컴퓨터에서만 맞는 링크가 저장소의 변경으로 보인다. */
export const projectHome = (project: { name: string; dir: string }): SkillHome => ({ scope: "project", label: project.name, dir: join(project.dir, SHARED), apps: [] });

/** 저장소의 뿌리까지의 폴더. 저장소가 아니면 그 폴더만. */
function repoFolders(root: string): string[] {
  const at = physical(root);
  const folders: string[] = [];
  for (let dir = at; ; dir = dirname(dir)) {
    folders.push(dir);
    if (existsSync(join(dir, ".git"))) return folders;
    if (dirname(dir) === dir) return [at];
  }
}

/** 맡긴 일이 속한 프로젝트(id)가 먼저이고, 그 폴더를 등록한 다른 프로젝트가 뒤에 온다. */
function projectsAt(root: string, project: string | undefined): Project[] {
  const all = listProjects();
  return [...new Set([...all.filter(({ id }) => id === project), ...projectsOf(root, all)])];
}

/**
 * root에서 도는 작업이 쓸 수 있는 자리. project는 그 일이 속한 프로젝트로 정해 둔 것이 있을 때 준다(projects.ts의 projectOfGraph). 가까운 것부터: 그 저장소, 프로젝트, 같은 프로젝트의 다른 저장소, 개인.
 * 한 작업이 프로젝트의 여러 저장소에 걸칠 수 있으므로 다른 저장소의 스킬도 이름으로 찾는다.
 */
export function skillHomes(root: string, project?: string): SkillHome[] {
  const user = physical(homedir());
  const projects = projectsAt(root, project);
  const folders = [...new Set([...repoFolders(root), ...projects.flatMap((project) => project.folders.map(physical))])].filter((dir) => dir !== user);
  const here = new Set(repoFolders(root));
  return [...folders.filter((dir) => here.has(dir)).map(repoHome), ...projects.map(projectHome), ...folders.filter((dir) => !here.has(dir)).map(repoHome), personalHome()];
}

/** own: 이 폴더에 실제로 있다. link: 공통 자리의 것으로 이어진다. outside: 다른 곳으로 가는 링크다 (사용자나 다른 도구가 만들었으므로 건드리지 않는다). */
export interface SkillPlace {
  place: PlaceName;
  dir: string;
  kind: "own" | "link" | "outside";
}

/**
 * shared: 공통 자리에 있고 모두에게 보인다. unlinked: 공통 자리에 있는데 Claude Code에는 보이지 않는다.
 * scattered: 앱의 폴더에만 있거나 같은 것이 여러 벌이다. differs: 이름은 같은데 내용이 다르다.
 * linked: 다른 곳으로 가는 링크뿐이다. managed: 플러그인이나 계정이 관리한다. 그 앱이 갱신하므로 옮기지 않는다.
 */
export type SkillState = "shared" | "unlinked" | "scattered" | "differs" | "linked" | "managed";

export interface Skill {
  /** 노드의 skills에 적는 이름. */
  name: string;
  description: string;
  scope: SkillScope;
  /** 원본이 있는 자리의 이름 (SkillHome.label). 플러그인이면 플러그인의 이름. */
  label: string;
  state: SkillState;
  /** 읽는 폴더. */
  dir: string;
  places: SkillPlace[];
  /** 더 가까운 자리에 같은 이름이 있어, 이름으로 부르면 그것이 쓰인다. */
  hidden?: true;
  /** 이 일이 속한 프로젝트에 넣어 둔 스킬이다. */
  picked?: true;
}

const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};
export const isThere = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** 한 자리에서 이 이름의 스킬이 놓인 곳. */
export function placesOf(home: SkillHome, name: string): SkillPlace[] {
  const original = real(join(home.dir, name));
  const at = (place: PlaceName, dir: string): SkillPlace[] => {
    const path = join(dir, name);
    if (!isSkill(path)) return [];
    const target = real(path);
    const kind = place !== "shared" && target === original ? "link" : target === join(physical(dir), name) ? "own" : "outside";
    return [{ place, dir: path, kind }];
  };
  return [...at("shared", home.dir), ...home.apps.flatMap(({ app, dir }) => at(app, dir))];
}

export function stateOf(places: SkillPlace[], home: SkillHome): SkillState {
  const shared = places.find((p) => p.place === "shared");
  const apart = places.filter((p) => p.place !== "shared" && p.kind === "own");
  if (apart.length > 0) {
    const digests = new Set([...(shared ? [shared] : []), ...apart].map((p) => digestOf(p.dir) ?? p.dir));
    return digests.size > 1 ? "differs" : "scattered";
  }
  if (!shared) return "linked";
  const claude = home.apps.find(({ app }) => app === "claude-code");
  return claude && usesClaude() && !isThere(join(claude.dir, basename(shared.dir))) ? "unlinked" : "shared";
}

const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((name) => SKILL_NAME.test(name));
  } catch {
    return [];
  }
};

/** 한 자리에 있는 스킬. */
export function skillsIn(home: SkillHome): Skill[] {
  const names = [...new Set([home.dir, ...home.apps.map(({ dir }) => dir)].flatMap(namesIn))].sort();
  return names.flatMap((name) => {
    const places = placesOf(home, name);
    return places.length ? [{ name, description: aboutOf(skillText(places[0]!.dir)), scope: home.scope, label: home.label, state: stateOf(places, home), dir: places[0]!.dir, places }] : [];
  });
}

const readJson = (path: string): Record<string, unknown> => {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** 켜져 있는 플러그인의 이름과 폴더. mshr 자신의 스킬은 리드가 이미 읽으므로 뺀다. */
function plugins(root: string): { name: string; dir: string }[] {
  const at = physical(root);
  const enabled = Object.assign({}, ...[join(claudeHome(), "settings.json"), join(at, ".claude", "settings.json"), join(at, ".claude", "settings.local.json")].map((file) => readJson(file).enabledPlugins)) as Record<string, unknown>;
  const installed = readJson(join(claudeHome(), "plugins", "installed_plugins.json")).plugins as Record<string, { installPath?: string; projectPath?: string }[]> | undefined;
  const claude = Object.entries(installed ?? {}).flatMap(([id, copies]) => {
    const here = enabled[id] === true && Array.isArray(copies) ? copies.find((c) => !c.projectPath || physical(c.projectPath) === at) : undefined;
    return here?.installPath ? [{ name: id.split("@")[0]!, dir: here.installPath }] : [];
  });
  let config = "";
  try {
    config = readFileSync(join(codexHome(), "config.toml"), "utf8");
  } catch {
    // Codex를 쓰지 않는다.
  }
  const codex = [...config.matchAll(/^\[plugins\."([^"@/\\]+)@([^"@/\\]+)"\]([^[]*)/gm)].flatMap(([, name, market, body]) => {
    if (!/^\s*enabled\s*=\s*true\b/m.test(body!)) return [];
    const versions = join(codexHome(), "plugins", "cache", market!, name!);
    const latest = namesIn(versions).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
    return latest ? [{ name: name!, dir: join(versions, latest) }] : [];
  });
  // 같은 플러그인을 두 앱에 깔았으면 하나만 보인다.
  return [...new Map([...codex, ...claude].map((p) => [p.name, p])).values()].filter((p) => p.name !== "mshr" && SKILL_NAME.test(p.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** 플러그인의 스킬 폴더: skills/ 아래와, 매니페스트가 더 적은 곳. */
function skillFolders(plugin: string): string[] {
  const more = [".claude-plugin", ".codex-plugin"].flatMap((folder) => readJson(join(plugin, folder, "plugin.json")).skills ?? []);
  const inside = more.filter((path): path is string => typeof path === "string").map((path) => join(plugin, path)).filter((dir) => dir.startsWith(plugin + sep));
  const folders = [join(plugin, "skills"), ...inside].flatMap((dir) => (isSkill(dir) ? [dir] : namesIn(dir).sort().map((name) => join(dir, name))));
  return [...new Set(folders.map((dir) => dir.replace(/[/\\]+$/, "")))];
}

/** 플러그인과 계정의 스킬. */
export function managedSkills(root: string): Skill[] {
  const one = (owner: string, dir: string): Skill[] =>
    isSkill(dir) && SKILL_NAME.test(basename(dir)) ? [{ name: `${owner}:${basename(dir)}`, description: aboutOf(skillText(dir)), scope: "personal", label: owner, state: "managed", dir, places: [] }] : [];
  const inPlugins = plugins(root).flatMap(({ name, dir }) => skillFolders(dir).flatMap((skill) => one(name, skill)));
  // claude.ai 계정의 스킬. Claude Code가 계정마다 폴더를 두고 맞춰 준다.
  const synced = join(claudeHome(), "skills", "synced");
  const account = namesIn(synced).flatMap((bucket) => namesIn(join(synced, bucket)).sort().flatMap((skill) => one("anthropic-skills", join(synced, bucket, skill))));
  return [...inPlugins, ...account];
}

/**
 * 프로젝트에 넣어 둔 스킬 가운데 원본이 다른 자리(개인, 플러그인)에 있는 것의 이름. 사본을 만들지 않으므로 원본을 고치면 함께 바뀐다.
 * 프로젝트에만 있는 스킬은 프로젝트의 공통 자리에 있다.
 */
const picksFile = (project: { dir: string }) => join(project.dir, "skills.json");
export function projectPicks(project: { dir: string }): string[] {
  const { use } = readJson(picksFile(project));
  return Array.isArray(use) ? use.filter((name): name is string => typeof name === "string" && SKILL_REF.test(name)) : [];
}
export function pickSkill(project: { dir: string }, name: string, on: boolean): void {
  const rest = projectPicks(project).filter((one) => one !== name);
  mkdirSync(project.dir, { recursive: true });
  replaceFile(picksFile(project), JSON.stringify({ use: on ? [...rest, name].sort() : rest }, null, 1) + "\n");
}

/** root에서 쓸 수 있는 스킬. 같은 이름이 여러 자리에 있으면 모두 보이되, 쓰이는 것은 맨 앞의 것이다. */
export function listSkills(root: string, project?: string): Skill[] {
  const seen = new Set<string>();
  const picks = new Set(projectsAt(root, project).flatMap(projectPicks));
  return [...skillHomes(root, project).flatMap(skillsIn), ...managedSkills(root)].map((found) => {
    const skill = found.scope === "project" || picks.has(found.name) ? { ...found, picked: true as const } : found;
    if (seen.has(skill.name)) return { ...skill, hidden: true as const };
    seen.add(skill.name);
    return skill;
  });
}

/** 노드에 적힌 이름이 가리키는 폴더. */
export function findSkill(root: string, name: string, project?: string): string | undefined {
  if (!SKILL_REF.test(name)) return undefined;
  if (name.includes(":")) return managedSkills(root).find((skill) => skill.name === name)?.dir;
  for (const home of skillHomes(root, project)) {
    const [first] = placesOf(home, name);
    if (first) return first.dir;
  }
  return undefined;
}
