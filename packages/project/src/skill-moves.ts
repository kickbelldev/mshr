import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { aboutOf, copySkill, digestOf, frontmatter, isSkill, NEW_SKILL_NAME, physical, replaceFile, rewriteSkill, sha256, SKILL_FILE, type SkillContents, skillContents, skillFiles, skillText, STATE_DIR } from "@mshr/core";
import { isThere, placesOf, stateOf, usesClaude, type PlaceName, type SkillHome, type SkillPlace } from "./skill-places.js";
import { stateHome } from "./state-home.js";

/**
 * 스킬 폴더를 바꾸는 일: 흩어진 것을 공통 자리로 모으고, 새 스킬을 저장한다.
 *
 * 사용자가 쓰던 파일이므로 세 가지를 지킨다. 먼저 무엇을 할지 보이고 그때 본 그대로일 때만 한다(code).
 * 밀려나는 것은 지우지 않고 백업 폴더로 옮긴다. 중간에 실패하면 옮긴 것을 되돌린다.
 */

const backupDir = () => join(stateHome(), "skill-backups", new Date().toISOString().replace(/[:.]/g, "-"));

/** 옮기고, 실패하면 되돌릴 수 있게 적어 둔다. */
class Moves {
  private undo: (() => void)[] = [];
  private kept = backupDir();
  /** 백업으로 옮긴 것이 있으면 그 폴더. */
  backup?: string;

  move(from: string, to: string): void {
    mkdirSync(dirname(to), { recursive: true });
    try {
      renameSync(from, to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      // 다른 디스크다. 다 복사한 뒤에만 원래 것을 지운다.
      cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      rmSync(from, { recursive: true });
    }
    this.undo.push(() => new Moves().move(to, from));
  }

  /** 백업으로 치운다. as: 어디에 있던 것인가. */
  stash(dir: string, as: PlaceName | "draft"): void {
    this.backup = this.kept;
    this.move(dir, join(this.kept, basename(dir), as));
  }

  link(at: string, target: string): void {
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(relative(physical(dirname(at)), physical(target)), at, "dir");
    this.undo.push(() => rmSync(at));
  }

  unlink(at: string): void {
    const target = readlinkSync(at);
    rmSync(at);
    this.undo.push(() => symlinkSync(target, at, "dir"));
  }

  /** 다 되거나, 아무것도 바뀌지 않거나. */
  static all(work: (moves: Moves) => void): Moves {
    const moves = new Moves();
    try {
      work(moves);
      return moves;
    } catch (e) {
      for (const step of moves.undo.reverse()) step();
      throw e;
    }
  }
}

/** Claude Code가 공통 자리의 스킬을 보게 한다. 그 이름의 것이 이미 있으면 건드리지 않는다. */
function showToClaude(moves: Moves, home: SkillHome, name: string): void {
  const claude = home.apps.find(({ app }) => app === "claude-code");
  if (!claude || !usesClaude()) return;
  const at = join(claude.dir, name);
  if (!isThere(at)) moves.link(at, join(home.dir, name));
}

export interface GatherPlan {
  name: string;
  /** 같은 이름으로 있는 것. 내용이 같은 것끼리 묶는다. */
  versions: { places: PlaceName[]; dirs: string[]; files: number; changedAt: number; description: string }[];
  /** 남길 것. 내용이 서로 다르면 사용자가 고를 때까지 없다. */
  keep?: PlaceName;
  /** 할 일을 차례로. */
  steps: string[];
  /** 옮기면 달라질 수 있는 것. */
  notes: string[];
  /** 이 계획을 보았다는 표시. */
  code: string;
}

const changedAt = (dir: string) => Math.max(...skillFiles(dir).map((file) => lstatSync(join(dir, file)).mtimeMs));

/** 이 이름의 스킬을 공통 자리로 모으려면 무엇을 해야 하는가. 이미 모여 있으면 undefined. */
export function gatherPlan(home: SkillHome, name: string, keep?: PlaceName): GatherPlan | undefined {
  const places = placesOf(home, name);
  const state = stateOf(places, home);
  if (!["scattered", "differs", "unlinked"].includes(state)) return undefined;
  const mine = places.filter((p) => p.place === "shared" || p.kind === "own");
  const byContent = new Map<string, SkillPlace[]>();
  for (const place of mine) {
    // 링크가 든 폴더는 옮기면 링크가 엉뚱한 곳을 가리킬 수 있다.
    const digest = digestOf(place.dir);
    if (!digest) throw new Error(`${place.dir} holds links or is too large, so mshr does not move it. Move it to ${home.dir} yourself`);
    byContent.set(digest, [...(byContent.get(digest) ?? []), place]);
  }
  const versions = [...byContent.values()].map((same) => ({
    places: same.map((p) => p.place), dirs: same.map((p) => p.dir), files: skillFiles(same[0]!.dir).length,
    changedAt: changedAt(same[0]!.dir), description: aboutOf(readFileSync(join(same[0]!.dir, SKILL_FILE), "utf8")),
  }));
  if (keep && !mine.some((p) => p.place === keep)) throw new Error(`there is no ${name} in ${keep}; choose one of ${mine.map((p) => p.place).join(", ")}`);
  const chosen = keep ? mine.find((p) => p.place === keep) : versions.length === 1 ? mine[0] : undefined;
  const steps: string[] = [];
  if (chosen) {
    const target = join(home.dir, name);
    const sameAsShared = versions.some((v) => v.places.includes("shared") && v.places.includes(chosen.place));
    const stays = sameAsShared ? "shared" : chosen.place;
    if (stays !== "shared") steps.push(`move ${chosen.dir} to ${target}`);
    for (const p of mine) if (p.place !== stays) steps.push(`move ${p.dir} to the backup folder`);
    const claude = home.apps.find(({ app }) => app === "claude-code");
    if (claude && usesClaude() && !places.some((p) => p.place === "claude-code" && p.kind !== "own")) steps.push(`link ${join(claude.dir, name)} to it, for Claude Code`);
  }
  const text = versions.map((_, i) => readFileSync(join([...byContent.values()][i]![0]!.dir, SKILL_FILE), "utf8")).join("\n");
  return {
    name, versions, ...(chosen ? { keep: chosen.place } : {}), steps,
    notes: state !== "unlinked" && /(^|[\s("'`])\.\.\//m.test(text) ? ["it mentions files outside its own folder (../), which do not move with it"] : [],
    code: sha256(JSON.stringify([home.dir, name, chosen?.place ?? null, places.map((p) => [p.place, p.kind, digestOf(p.dir) ?? null])])).slice(0, 16),
  };
}

/** 본 계획 그대로 모은다. 밀려난 것을 둔 폴더를 돌려준다. */
export function gather(home: SkillHome, name: string, code: string, keep?: PlaceName): { backup?: string } {
  const plan = gatherPlan(home, name, keep);
  if (!plan) return {};
  if (!plan.keep) throw new Error(`the ${plan.versions.length} copies of ${name} differ; choose which one to keep`);
  if (plan.code !== code) throw new Error(`${name} changed since it was shown. Nothing was moved; look again`);
  const mine = placesOf(home, name).filter((p) => p.place === "shared" || p.kind === "own");
  const same = plan.versions.find((v) => v.places.includes(plan.keep!))!;
  const stays = same.places.includes("shared") ? "shared" : plan.keep;
  const { backup } = Moves.all((moves) => {
    for (const place of mine) if (place.place !== stays) moves.stash(place.dir, place.place);
    if (stays !== "shared") moves.move(mine.find((p) => p.place === stays)!.dir, join(home.dir, name));
    showToClaude(moves, home, name);
  });
  return backup ? { backup } : {};
}

/** 에이전트가 쓴 스킬. 사용자가 읽고 저장하기 전에는 어느 에이전트에게도 보이지 않는다. */
export interface SkillDraft extends Partial<SkillContents> {
  name: string;
  description: string;
  dir: string;
  /** 이 초안을 쓴 일 (그래프 이름). */
  from?: string;
  /** 저장하기 전에 고쳐야 할 것. */
  problems: string[];
}

/** 초안은 그 프로젝트의 상태 폴더에 둔다. 에이전트가 묻지 않고 쓸 수 있고 Git에는 보이지 않는다. */
const draftsDir = (root: string) => join(root, STATE_DIR, "skill-drafts");
export function draftDir(root: string, name: string): string {
  if (!NEW_SKILL_NAME.test(name) || name.length > 64) throw new Error(`not a skill name: ${name}. Use lower-case letters, digits and single hyphens`);
  return join(draftsDir(root), name);
}

const fromFile = (root: string, name: string) => `${draftDir(root, name)}.from`;
/** 앱에서 맡긴 일이 쓴 초안이라고 적어 둔다. 그 일의 화면에서 바로 읽을 수 있게 한다. */
export function noteDraft(root: string, name: string, from: string): void {
  writeFileSync(fromFile(root, name), from);
}
function fromOf(root: string, name: string): { from?: string } {
  try {
    return { from: readFileSync(fromFile(root, name), "utf8") };
  } catch {
    return {};
  }
}

export function checkDraft(root: string, name: string): SkillDraft {
  const dir = draftDir(root, name);
  if (!isSkill(dir)) return { name, description: "", dir, problems: [`there is no ${SKILL_FILE} yet`] };
  try {
    const contents = skillContents(dir);
    const head = frontmatter(contents.text);
    const description = aboutOf(contents.text);
    const problems = [
      ...(head.name !== name ? [`the name at the top of ${SKILL_FILE} must be ${name}, the same as its folder`] : []),
      ...(description ? [] : [`${SKILL_FILE} needs a description at the top that says when to use it`]),
      ...(contents.text.replace(/^\uFEFF?---[\s\S]*?\n---/, "").trim() ? [] : [`${SKILL_FILE} has no instructions`]),
    ];
    return { name, description, dir, ...contents, ...fromOf(root, name), problems };
  } catch (e) {
    return { name, description: "", dir, problems: [(e as Error).message] };
  }
}

export function listDrafts(root: string): SkillDraft[] {
  try {
    return readdirSync(draftsDir(root)).filter((name) => NEW_SKILL_NAME.test(name) && isSkill(join(draftsDir(root), name))).sort().map((name) => checkDraft(root, name));
  } catch {
    return [];
  }
}

/** 버린 초안도 백업 폴더에 남는다. */
export function discardDraft(root: string, name: string): void {
  const dir = draftDir(root, name);
  if (existsSync(dir)) Moves.all((moves) => moves.stash(dir, "draft"));
  rmSync(fromFile(root, name), { force: true });
}

function refuseTaken(home: SkillHome, name: string): void {
  const taken = [home.dir, ...home.apps.map(({ dir }) => dir)].map((dir) => join(dir, name)).find(isThere);
  if (taken) throw new Error(`there already is a skill named ${name}: ${taken}`);
}

/** 사용자가 읽은 내용(digest)의 초안을 스킬로 저장한다. */
export function saveDraft(root: string, name: string, digest: string, home: SkillHome): string {
  const draft = checkDraft(root, name);
  if (draft.problems.length) throw new Error(draft.problems.join("; "));
  if (draft.digest !== digest) throw new Error(`${name} changed since it was shown. Nothing was saved; read it again`);
  refuseTaken(home, name);
  const target = join(home.dir, name);
  mkdirSync(home.dir, { recursive: true });
  // 읽은 그 내용만 저장되게 해시를 보며 복사한다. 옮기면 그사이 에이전트가 고친 것이 섞일 수 있다.
  copySkill(draft.dir, target, digest);
  Moves.all((moves) => showToClaude(moves, home, name));
  rmSync(draft.dir, { recursive: true, force: true });
  rmSync(fromFile(root, name), { force: true });
  return target;
}

/** 다듬은 설명. 설명이나 안내가 비었으면 받지 않는다. */
function saidOf({ description, body }: { description: string; body: string }): string {
  const about = description.replace(/\s+/g, " ").trim();
  if (!about) throw new Error("Say when to use it.");
  if (!body.trim()) throw new Error("Write the instructions.");
  return about;
}

/** 사용자가 직접 쓴 스킬을 저장한다. */
export function writeSkill(home: SkillHome, { name, description, body }: { name: string; description: string; body: string }): string {
  if (!NEW_SKILL_NAME.test(name) || name.length > 64) throw new Error("Use lower-case letters, digits and single hyphens in the name.");
  const about = saidOf({ description, body });
  refuseTaken(home, name);
  const target = join(home.dir, name);
  mkdirSync(target, { recursive: true });
  // JSON 글자열은 YAML에서도 같은 글로 읽힌다.
  writeFileSync(join(target, SKILL_FILE), `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---\n\n${body.trim()}\n`);
  Moves.all((moves) => showToClaude(moves, home, name));
  return target;
}

/**
 * 고치거나 지울 수 있는 자리. 진짜 폴더가 하나뿐이어야 무엇을 바꾸는지 분명하다. 여러 벌이면 먼저 모으고,
 * 다른 곳으로 가는 링크와 읽을 수 없는 폴더는 건드리지 않는다.
 */
export function editable(home: SkillHome, name: string): SkillPlace | undefined {
  const [one, ...more] = placesOf(home, name).filter(({ kind }) => kind === "own");
  return one && more.length === 0 && digestOf(one.dir) ? one : undefined;
}

/** digest: 사용자가 읽은 내용. 그새 바뀌었으면 아무것도 하지 않는다. */
function asRead(home: SkillHome, name: string, digest: string): SkillPlace {
  const place = editable(home, name);
  if (!place || digestOf(place.dir) !== digest) throw new Error(`${name} changed since it was shown. Nothing was saved; read it again`);
  return place;
}

export function amendSkill(home: SkillHome, name: string, digest: string, said: { description: string; body: string }): void {
  const description = saidOf(said);
  const { dir } = asRead(home, name, digest);
  replaceFile(join(dir, SKILL_FILE), rewriteSkill(skillText(dir), { description, body: said.body }));
}

/** 백업 폴더로 치운다. 그 폴더를 돌려준다. */
export function removeSkill(home: SkillHome, name: string, digest: string): string {
  const place = asRead(home, name, digest);
  // 스킬 폴더 전체가 공통 자리로 이어져 있으면 그 안의 것은 링크가 아니라 원본이다.
  const links = placesOf(home, name).filter(({ dir }) => lstatSync(dir).isSymbolicLink());
  return Moves.all((moves) => {
    for (const link of links) moves.unlink(link.dir);
    moves.stash(place.dir, place.place);
  }).backup!;
}
