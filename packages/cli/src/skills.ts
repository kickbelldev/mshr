import { join } from "node:path";
import { acceptCode, listSkills, mshCommand, removeSkill, saveSkill, shellQuote, SKILL_FILE, skillDir, type SkillRecord } from "@mshr/core";
import { list, UsageError } from "./input.js";
import { oneLine } from "./render.js";
import { openSource, type FoundSkill, type SourceContents } from "./skill-source.js";

type Out = (text: string, data: unknown) => void;

/** 남이 쓴 글을 터미널에 찍을 때 화면을 바꾸는 제어 문자를 뺀다. */
const plain = (text: string) => text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");

const from = (s: { source: string; commit?: string }) => `${s.source}${s.commit ? ` @ ${s.commit.slice(0, 10)}` : ""}`;

function pick({ skills, unusable, leftOut, source }: SourceContents, only: string[]): FoundSkill[] {
  const missing = only.filter((name) => !skills.some((s) => s.name === name));
  if (missing.length) throw new UsageError(`${source} has no skill ${missing.join(", ")} that can be added. It has: ${skills.map((s) => s.name).join(", ") || "none"}`);
  if (skills.length === 0) {
    const why = unusable.length ? `: ${unusable.map((u) => `${u.path}: ${u.reason}`).join("; ")}` : leftOut.length ? `; its plugin has only ${leftOut[0]!.parts.join(", ")}, which mshr does not bring in` : "";
    throw new UsageError(`no skill to add in ${source}${why}`);
  }
  return only.length ? skills.filter((s) => only.includes(s.name)) : skills;
}

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** 하나만 볼 때는 다 보여 주고, 여럿이면 줄인다. */
function describe(s: FoundSkill, brief: boolean): string[] {
  const scripts = brief && s.scripts.length > 5 ? `${s.scripts.slice(0, 5).join(", ")} and ${s.scripts.length - 5} more` : s.scripts.join(", ");
  return [
    `${s.name}: ${brief ? oneLine(s.description, 200) : s.description}`,
    `  ${s.files.length} file${s.files.length > 1 ? "s" : ""}, ${size(s.bytes)}${s.scripts.length ? `; an agent could run: ${scripts}` : "; no scripts"}`,
    ...s.notes.map((n) => `  note: ${n}`),
    ...(s.replaces ? [s.replaces.same ? "  already here, unchanged" : `  replaces the one from ${from(s.replaces)}; changed: ${s.replaces.changed.join(", ") || "file permissions"}`] : []),
  ];
}

/**
 * msh skills add: 두 걸음이다. --accept 없이는 무엇이 들어 있는지만 보여 주고, 사용자가 본 내용의 표시를 --accept로 주면 저장한다.
 * 그 사이 내용이 바뀌었으면 표시가 달라 저장하지 않는다. 앱 화면도 같은 두 걸음을 --json으로 쓴다.
 */
function add(source: string, only: string[], accept: string | undefined, out: Out): number {
  // 사용자가 보지 않는 곳에서 도는 에이전트가 자기나 다른 작업에게 줄 지시문을 들이지 못하게 한다: 헤드리스 작업과, 데스크톱 앱의 리드.
  if (accept !== undefined && process.env.MSHR_PROMPT_FILE) throw new UsageError("a step cannot add skills; only the user decides that. Ask with msh ask user");
  if (accept !== undefined && process.env.MSHR_DESKTOP) throw new UsageError("only the user adds skills, on the Skills page of the mshr app. Ask with msh ask user");
  return openSource(source, (contents, root) => {
    const picked = pick(contents, only);
    const code = acceptCode(picked);
    const { commit, unusable, leftOut } = contents;
    const where = { source: contents.source, ...(commit ? { commit } : {}) };
    if (accept === undefined) {
      const again = [`skills add ${shellQuote(source)}`, ...(only.length ? [`--only ${only.join(",")}`] : []), `--accept ${code}`].join(" ");
      const shown = picked.length === 1 ? ["", `${SKILL_FILE}:`, ...picked[0]!.text.trimEnd().split("\n").map((l) => `  | ${l}`)] : ["", `to read one in full, or add only some: --only <name>[,<name>]`];
      out(plain([
        `${from(where)} has ${picked.length === 1 ? "this skill" : `${picked.length} skills`}. Nothing was added yet.`, "",
        ...picked.flatMap((s) => describe(s, picked.length > 1)),
        ...unusable.map((u) => `cannot add ${u.path}: ${u.reason}`),
        ...leftOut.map((p) => `left out of ${p.plugin}: ${p.parts.join(", ")} (mshr brings in skills only)`),
        ...shown, "",
        "A skill is instructions and scripts written by someone else, and your agents will follow it. If you trust it, add exactly this content:",
        `  ${mshCommand(again)}`,
      ].join("\n")), { ok: true, added: false, ...where, accept: code, skills: picked, unusable, leftOut });
      return 0;
    }
    if (accept !== code) throw new UsageError(`this is not what was shown: the content or the choice of skills changed since. Nothing was added. Look again: ${mshCommand(`skills add ${shellQuote(source)}`)}`);
    const added = picked.map((s) => saveSkill(join(root, s.path), { ...where, name: s.name, description: s.description, path: s.path, digest: s.digest }));
    out(plain(`added ${added.map((s) => s.name).join(", ")}. Give one to a step with skills: [${added[0]!.name}] in the graph file, or ${mshCommand("add")} ... --skills ${added[0]!.name}`), { ok: true, added: true, skills: added.map(shownRecord) });
    return 0;
  });
}

const shownRecord = (s: SkillRecord) => ({ ...s, dir: skillDir(s.name) });

export function skillsCommand(rest: string[], values: { only?: string[]; accept?: string }, out: Out): number {
  const [action = "list", ...args] = rest;
  if (action === "list" && args.length === 0) {
    const all = listSkills();
    out(plain(all.map((s) => `${s.name}: ${s.description}\n  from ${from(s)}`).join("\n")) || `no skills yet. Bring some in: ${mshCommand("skills add")} <owner/repo | address | folder>`, { skills: all.map(shownRecord) });
    return 0;
  }
  if (action === "add" && args.length === 1) return add(args[0]!, (values.only ?? []).flatMap((v) => list(v)), values.accept, out);
  if (action === "remove" && args.length > 0) {
    const unknown = args.filter((name) => !listSkills().some((s) => s.name === name));
    if (unknown.length) throw new UsageError(`no such skill: ${unknown.join(", ")}`);
    args.forEach(removeSkill);
    out(`removed ${args.join(", ")}`, { ok: true, removed: args });
    return 0;
  }
  throw new UsageError(`usage: ${mshCommand("skills")} [list] | add <owner/repo | address | folder> [--only a,b] [--accept <code>] | remove <name>...`);
}
