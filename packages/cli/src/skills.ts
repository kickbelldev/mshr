import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { graphName, graphRoot, mshCommand, sha256, shellQuote, SKILL_FILE } from "@mshr/core";
import { checkDraft, draftDir, findSkill, gather, gatherPlan, listDrafts, listSkills, noteDraft, personalHome, projectOfGraph, repoHome, saveDraft, skillHomes, type GatherPlan, type PlaceName, type Skill, type SkillDraft, type SkillHome } from "@mshr/project";
import { list, UsageError } from "./input.js";
import { oneLine } from "./render.js";

/**
 * msh skills: 이 컴퓨터의 스킬을 보고, 흩어진 것을 공통 자리(.agents/skills)로 모으고, 에이전트가 쓴 초안을 저장한다.
 * 파일을 바꾸는 것은 두 걸음이다. --accept 없이는 무엇을 할지만 보여 주고, 그 표시를 --accept로 주면 본 그대로일 때만 한다.
 */

type Out = (text: string, data: unknown) => void;
type Values = { keep?: string; to?: string; accept?: string };

/** 남이 쓴 글을 터미널에 찍을 때 화면을 바꾸는 제어 문자를 뺀다. */
const plain = (text: string) => text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
const PLACES: PlaceName[] = ["shared", "claude-code", "codex"];

/** 사용자가 보지 않는 곳에서 도는 에이전트가 스스로 허락하지 못하게 한다: 헤드리스 작업과, 데스크톱 앱의 리드. */
function onlyTheUser(accept: string | undefined): void {
  if (accept === undefined) return;
  if (process.env.MSHR_PROMPT_FILE) throw new UsageError("a step cannot change the user's skills; only the user decides that. Ask with msh ask user");
  if (process.env.MSHR_DESKTOP) throw new UsageError("only the user changes skills, on the Skills page of the mshr app");
}

const whereOf = (s: Skill) => (s.state === "managed" ? `plugin ${s.label}` : s.scope === "personal" ? "personal" : `${s.scope === "repo" ? "repository" : "project"} ${s.label}`);
const NOTE: Partial<Record<Skill["state"], string>> = {
  unlinked: "Claude Code does not see this one",
  scattered: "not in the shared place yet",
  differs: "copies with the same name differ",
  linked: "a link to another folder",
};

/** 어디서 부르는가: 그 폴더와, 부른 그래프가 속한 프로젝트로 정해 둔 것. */
interface Here { root: string; project: string | undefined }

function show({ root, project }: Here, out: Out): number {
  const skills = listSkills(root, project);
  const drafts = listDrafts(root);
  const loose = skills.filter((s) => s.state === "scattered" || s.state === "differs" || s.state === "unlinked");
  const lines = [
    ...skills.map((s) => `${s.name}: ${oneLine(s.description, 200)}\n  ${[whereOf(s), NOTE[s.state], s.picked && "chosen for this project", s.hidden && "hidden by a nearer one with the same name"].filter(Boolean).join("; ")}`),
    ...drafts.map((d) => `draft ${d.name}: ${oneLine(d.description, 200)}\n  an agent wrote it. Read and save it: ${mshCommand(`skills save ${d.name}`)}`),
    ...(loose.length ? ["", `${loose.length} not shared by every agent yet. See what gathering them would do: ${mshCommand("skills gather")}`] : []),
  ];
  out(plain(lines.join("\n")) || `no skills on this computer. Start one: ${mshCommand("skills draft")} <name>`, { skills, drafts });
  return 0;
}

const describe = (plan: GatherPlan): string[] => [
  `${plan.name}:`,
  ...(plan.keep
    ? plan.steps.map((step) => `  ${step}`)
    : [
        "  the copies differ, so choose which one to keep. The other goes to the backup folder",
        ...plan.versions.map((v) => `  --keep ${v.places[0]}: ${v.dirs.join(", ")} (${v.files} file${v.files > 1 ? "s" : ""}, changed ${new Date(v.changedAt).toISOString().slice(0, 16).replace("T", " ")} UTC)`),
      ]),
  ...plan.notes.map((note) => `  note: ${note}`),
];

function gatherCommand({ root, project }: Here, names: string[], { keep, accept }: Values, out: Out): number {
  onlyTheUser(accept);
  if (keep !== undefined && (!PLACES.includes(keep as PlaceName) || names.length !== 1)) throw new UsageError(`--keep takes one of ${PLACES.join(", ")}, with one skill name`);
  const plans: { home: SkillHome; plan: GatherPlan }[] = [];
  const left: { name: string; reason: string }[] = [];
  for (const home of skillHomes(root, project)) {
    const here = names.length ? names : [...new Set(listSkills(root, project).filter((s) => s.scope === home.scope && s.label === home.label && s.places.length).map((s) => s.name))];
    for (const name of here) {
      try {
        const plan = gatherPlan(home, name, keep as PlaceName | undefined);
        if (plan) plans.push({ home, plan });
      } catch (e) {
        left.push({ name, reason: (e as Error).message });
      }
    }
  }
  const unknown = names.filter((name) => !findSkill(root, name, project));
  if (unknown.length) throw new UsageError(`no such skill: ${unknown.join(", ")}`);
  const ready = plans.filter(({ plan }) => plan.keep);
  const mark = sha256(ready.map(({ plan }) => plan.code).join()).slice(0, 16);
  if (accept === undefined) {
    const again = ["skills gather", ...names.map(shellQuote), ...(keep ? [`--keep ${keep}`] : []), `--accept ${mark}`].join(" ");
    out(plain([
      ...plans.flatMap(({ plan }) => describe(plan)),
      ...left.map(({ name, reason }) => `${name}: left as it is. ${reason}`),
      ...(plans.length + left.length === 0 ? ["every skill here is already shared"] : []),
      ...(ready.length ? ["", "Nothing was moved yet. If the user agrees, do exactly this:", `  ${mshCommand(again)}`] : []),
    ].join("\n")), { ok: true, gathered: false, ...(ready.length ? { accept: mark } : {}), plans: plans.map(({ home, plan }) => ({ ...plan, scope: home.scope, to: home.dir })), left });
    return 0;
  }
  if (!ready.length) throw new UsageError("nothing to gather");
  if (accept !== mark) throw new UsageError(`this is not what was shown: the skills or your choice changed since. Nothing was moved. Look again: ${mshCommand("skills gather")}`);
  const done = ready.map(({ home, plan }) => ({ name: plan.name, ...gather(home, plan.name, plan.code, keep as PlaceName | undefined) }));
  const backups = [...new Set(done.flatMap((d) => d.backup ?? []))];
  out(`gathered ${done.map((d) => d.name).join(", ")}${backups.length ? `\nwhat they replaced is kept in ${backups.join(", ")}` : ""}`, { ok: true, gathered: true, skills: done });
  return 0;
}

const EXAMPLE = (name: string) => `---\nname: ${name}\ndescription: <what it helps with, and when to use it>\n---\n\n<the instructions>`;

/** 에이전트가 새 스킬을 쓰는 길. 쓰는 곳을 알려 주고, 다 썼으면 모자란 것을 말한다. */
function draftCommand(root: string, name: string, out: Out): number {
  const dir = draftDir(root, name);
  mkdirSync(dir, { recursive: true });
  if (process.env.MSHR_DESKTOP && process.env.MSHR_GRAPH) noteDraft(root, name, process.env.MSHR_GRAPH);
  const draft = checkDraft(root, name);
  if (!existsSync(join(dir, SKILL_FILE))) {
    out(`Write the skill in ${dir}/${SKILL_FILE} (scripts and longer notes can go next to it):\n\n${EXAMPLE(name)}\n\nThen check it: ${mshCommand(`skills draft ${name}`)}`, { ok: true, draft });
    return 0;
  }
  const next = process.env.MSHR_DESKTOP ? "It waits on the Skills page of the mshr app, where the user reads and saves it." : `The user reads and saves it: ${mshCommand(`skills save ${name}`)}`;
  out(plain(draft.problems.length ? `not ready yet:\n${draft.problems.map((p) => `- ${p}`).join("\n")}` : `${name} is ready. ${next}`), { ok: draft.problems.length === 0, draft });
  return draft.problems.length ? 1 : 0;
}

function homeFor({ root, project }: Here, to: string | undefined): SkillHome {
  if (to === undefined || to === "personal") return personalHome();
  if (to === "repo") return repoHome(root);
  if (to === "project") {
    const projects = skillHomes(root, project).filter((home) => home.scope === "project");
    if (projects.length === 1) return projects[0]!;
    throw new UsageError(projects.length ? `this folder is in several projects: ${projects.map((p) => p.label).join(", ")}. Save it in the mshr app` : "this folder is not in a project of the mshr app");
  }
  throw new UsageError("--to takes personal, project or repo");
}

function saveCommand(here: Here, name: string, { to, accept }: Values, out: Out): number {
  const { root } = here;
  onlyTheUser(accept);
  const draft: SkillDraft = checkDraft(root, name);
  if (draft.problems.length) throw new UsageError(`${name} cannot be saved yet: ${draft.problems.join("; ")}`);
  const home = homeFor(here, to);
  const code = draft.digest!.slice(0, 16);
  if (accept === undefined) {
    out(plain([
      `${name}: ${draft.description}`,
      `  ${draft.files!.length} file${draft.files!.length > 1 ? "s" : ""}${draft.scripts!.length ? `; an agent could run: ${draft.scripts!.join(", ")}` : "; no scripts"}. In ${draft.dir}`,
      ...(draft.hidden!.length ? [`  note: has characters that do not show on screen but an agent reads: ${draft.hidden!.join(", ")}`] : []),
      "", ...draft.text!.trimEnd().split("\n").map((line) => `  | ${line}`), "",
      `Nothing was saved yet. If the user agrees, save exactly this to ${home.dir}:`,
      `  ${mshCommand(`skills save ${name}${to ? ` --to ${to}` : ""} --accept ${code}`)}`,
      ...(to ? [] : ["  (--to repo keeps it with this repository instead)"]),
    ].join("\n")), { ok: true, saved: false, accept: code, draft, to: home.dir });
    return 0;
  }
  if (accept !== code) throw new UsageError(`this is not what was shown: ${name} changed since. Nothing was saved. Read it again: ${mshCommand(`skills save ${name}`)}`);
  const dir = saveDraft(root, name, draft.digest!, home);
  out(`saved ${name} to ${dir}. Give it to a step with skills: [${name}]`, { ok: true, saved: true, name, dir });
  return 0;
}

export function skillsCommand(rest: string[], values: Values, out: Out): number {
  const [action = "list", ...args] = rest;
  const graph = graphName();
  const root = graphRoot(process.cwd(), graph) ?? process.cwd();
  const here: Here = { root, project: projectOfGraph(root, graph) };
  try {
    if (action === "list" && args.length === 0) return show(here, out);
    if (action === "gather") return gatherCommand(here, args.flatMap((arg) => list(arg)), values, out);
    if (action === "draft" && args.length === 1) return draftCommand(root, args[0]!, out);
    if (action === "save" && args.length === 1) return saveCommand(here, args[0]!, values, out);
  } catch (e) {
    throw e instanceof UsageError ? e : new UsageError((e as Error).message);
  }
  throw new UsageError(`usage: ${mshCommand("skills")} [list] | gather [name...] [--keep ${PLACES.join("|")}] [--accept <code>] | draft <name> | save <name> [--to personal|project|repo] [--accept <code>]`);
}
