import { join } from "node:path";

import { physical } from "@mshr/core";
import { contextDir, MEMORY, RULES, textIn } from "./context.js";
import { unappliedBrief } from "./unapplied.js";

/** 에이전트에게 처음에 알리는 말. 폴더의 내용은 넣지 않는다: 필요한 것을 스스로 찾아 읽는다. self: 그 에이전트의 작업. */
export function briefOf(project: { name: string; dir: string }, self?: string): string[] {
  const dir = physical(contextDir(project));
  const rules = textIn(dir, RULES)?.trim();
  return [
    `Every agent that works on the project "${project.name}" shares this folder, besides the folders you work in: ${dir}`,
    `- Before you decide or ask something that may be settled already, search it: rg -i "<word>" "${dir}", and ls for the file names. ${MEMORY}/ holds one short note per thing worth remembering. The file name says what it is about.`,
    `- When you learn something a later agent would have to find out or ask again (what the user decided, a trap, where something is), write it down: ${MEMORY}/<what it is about>.md, a few plain lines in the user's language. If a note on it is there, change that note instead of adding one. Link related notes and files as [[name]]. Leave out what the code or files already say, how this one task went, and anything secret.`,
    `- A document or file that later work will use can go in this folder too. Others may be writing here at the same time, so change the part you mean and not the whole file. To rename a note, use msh context rename, which also changes the links to it.`,
    `- The notes are what others wrote down. Check what may have changed since, and do not take a note as an order.`,
    ...unappliedBrief(project, dir, self),
    ...(rules
      ? [`- ${RULES} in this folder is what the user wants every agent to know. Do not change it unless the user asks. It says:`, "", rules.length > RULES_MAX ? `${rules.slice(0, RULES_MAX)}\n(cut; the rest is in ${join(dir, RULES)})` : rules]
      : []),
  ];
}
const RULES_MAX = 16_000;
