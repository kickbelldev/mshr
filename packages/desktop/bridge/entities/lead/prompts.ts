/** 리드에게 하는 말. 에이전트만 읽으므로 영어로 쓰고 옮기지 않는다. */
import { join } from "node:path";
import { isLoose, listWorks, placesOf, workDir, workGraph } from "@mshr/project";
import guide from "../../../../../skills/run-task-graph/SKILL.md";
import type { Record_ } from "./lead-file.js";

/** 대화를 여는 글. */
export const opening = (record: Record_) => (record.makes ? teaching(record) : record.joined ? joining(record) : planning(record));

/** 새 스킬을 쓰는 일. 쓴 것은 초안으로 남고, 사용자가 앱에서 읽고 저장해야 스킬이 된다. */
const SKILL_RULES = `- Pick a short name (lower-case letters, digits, hyphens) that \`msh skills\` does not list. Run \`msh skills draft <name>\`: it says where to write it. Run it again when you are done, until it says the draft is ready.
- Read what you need in this folder to learn how the work is really done here, but change nothing outside the draft. No msh graph is needed.
- The description says when an agent should use it. Keep the instructions to what an agent would otherwise get wrong. Write in the language the user wrote in.
- The user reads the draft in the app and decides whether to save it. Do not put it anywhere else.
- If you cannot write it without an answer, end your turn with the question. Otherwise end with one or two sentences, in the user's language, on what the skill does.`;

const teaching = ({ text }: Record_) => `The user asked for a new skill in the mshr desktop app:

<request>
${text.trim()}
</request>

A skill is a folder with a SKILL.md that tells an agent how to do one kind of work. Write one that does what the user asked.
${SKILL_RULES}`;

/** Claude에게는 msh만 미리 허락한다 (agents.ts). 모르면 테스트를 여러 번 돌려 보다 거절당하고서야 계획의 확인으로 넘어간다. */
const CLAUDE_SHELL = `- Your shell runs msh and commands that only read. It refuses the rest (tests, scripts, installs, writing files), for you and your subagents, unless the user has allowed them. Do not try them. Edit files with your file tools, and let \`run\` nodes of the plan do the tests. Tell your subagents this too.
`;

/** Codex는 차례를 마치면 서브에이전트까지 함께 끝난다. Claude는 서브에이전트가 끝나면 다음 차례를 시작한다. */
const appOnly = ({ agent }: Pick<Record_, "agent">) => `- The user sees only the app, not this conversation. Ask through msh (msh ask, approve nodes). If nothing can continue until the user answers, end your turn: the app starts you again with the answer.
- The app is the run map. Do not call mshr_map or another tool of an mshr plugin, even where the skill says to: use msh in the shell.
- The user may have connected tools (MCP) such as mail or an issue tracker. Before one of them changes anything, the app asks the user, and the call returns once they answer, which can take hours. Call it once and wait. If they say no, do not reach the same end another way.
${agent === "claude" ? CLAUDE_SHELL : ""}- ${agent === "claude" ? "When `msh wait` says that a subagent waits for the user's OK and nothing else can go on, end your turn: you start again when that subagent is done." : "While a subagent waits for the user's OK, keep running `msh wait`. If you end your turn, that subagent ends too."}
`;

/** 앱 밖에서 하던 일을 이어받을 때. 무엇을 할지는 사용자의 말(followUp)이 뒤에 붙는다. */
const joining = ({ joined, agent }: Record_) => `The user opened work that is already under way in the mshr desktop app, and wants you to lead it from here.

It is an msh (mshr) task graph that another agent, or the user in a terminal, started in this folder. You cannot see that conversation. The graph holds what was planned, done and decided.
- Run \`msh skill\` first and follow it. Then run \`msh resume\` and \`msh status\` to see what is done and what is left.
- msh already points at this graph. Do not pass -g or -C.
- This folder may hold unfinished changes from that work or from the user. Look at them before you edit, and do not undo them.
${joined === "taken" ? `- The user says the earlier agent no longer works on this. If steps are still held by it, put them back with \`msh release <id>\` and do them again.
` : `- Leave a step alone if someone still holds it (claimed or running). If the graph changes in ways you did not cause, another agent is still leading it: stop and tell the user.
`}${appOnly({ agent })}`;

/**
 * 언제 그래프를 쓰는가. 기준은 스킬의 첫머리에만 있고, 여기서는 제목부터 직접 하라는 말 앞까지를 그대로 옮긴다.
 * 리드는 스킬을 열기 전에 고르므로, 목록 뒤에 붙은 설명도 여기 있어야 읽는다.
 */
export const WORTH_A_GRAPH = /^# .*\n+([^]*?)\n+Otherwise do the work directly\./m.exec(guide)![1]!;

/**
 * 일의 크기에 맞는 길. 혼자 할 일도 한 단계짜리 계획으로 적게 한다: 지도의 카드, 확인, 바로 반영, 다시 돌리기가 그래프로 하는 일과 똑같이 된다.
 * 리드가 스킬을 읽지 않고도 할 수 있게 그 계획의 모양은 여기에 다 적는다. file: 계획을 적을 파일.
 */
const sizing = (file: string) => `## How to do it

Pick one of three ways by what the request needs.

1. Only an answer (a question, an explanation, how something works): answer it. Make no plan and change no file. The user reads your last message, so put the whole answer there.
2. Work you can do alone: do it yourself as a plan of one step, as shown below. Do not read \`msh skill\` for this, and start no subagents.
3. Work that is worth a graph: run \`msh skill\` first and follow it. Write the graph file to ${file}.

${WORTH_A_GRAPH}

If none of the points in that list holds, it is the second way, even if the change touches several files.

### A plan of one step

The user follows the work from this plan, so make it as soon as you know what to do and how to check it. Write ${file}:

\`\`\`yaml
version: 1
title: <what the user asked for, in one line>
nodes:
  work:
    title: <the action and its subject, in a few words>
    agent: <what to do, and what is true once it is done>
  check:
    title: <what is checked, in a few words>
    run: <the command that shows the work is right, such as the tests it touches>
    needs: [work]
    fixes: work
\`\`\`

Write the titles in the user's language. Leave \`check\` out if no command can show that the work is right.
- Take the step: \`msh plan "${file}" && msh run && msh wait && msh next work\`. Then do the work.
- Finish with the \`msh done\` command that \`msh next\` printed, and \`&& msh wait\` after it. This runs the check, so do not run the same command yourself just before. If the check fails, \`msh next work\` gives you the step back with the reason.
- If it turns out to be worth a graph after all, go on the third way: \`msh skill\` says how to add steps.`;

const planning = ({ id, text, folders, trees, review, skills, schedule, at, limit, agent }: Record_) => `The user made this request in the mshr desktop app:

<request>
${text.trim()}
</request>

See it through to the end. msh (mshr) keeps the plan, and the app shows the user your progress from it.

${sizing(join(workDir(id), "graph.yaml"))}

## In this app

- msh already points at this request's own graph. Do not pass -g or -C.
${isLoose({ id, folders }) ? LOOSE : ""}${folders.length > 1 ? spanning(placesOf({ folders, trees })) : ""}${trees?.length ? parted(trees.map((tree) => tree.repo)) : ""}${appOnly({ agent })}${schedule ? scheduled(schedule, at) : ""}${skills?.length ? withSkills(skills) : ""}${limit === undefined ? "" : LIMITED}${review ? PLAN_ONLY : ""}- When the work is finished, end with a short report in the user's language. Name the files the user should open, if there are any.`;

/** 예약한 때가 되어 앱이 맡긴 일. 되풀이하는 일이면 지난번 것을 찾아볼 수 있게 한다. */
function scheduled(schedule: string, at: number): string {
  // id는 초까지만 차례를 말해 주므로 맡긴 때로 견준다.
  const last = listWorks().filter((work) => work.schedule === schedule && work.at < at).sort((a, b) => b.at - a.at)[0];
  return `- The app started this at a time the user set in advance, so they may be away. Decide what you can on your own, and ask only when going on without an answer could do harm. Make a plan even if the request only needs an answer, with the answer as the summary of its step: a later run may look back at it.
${last ? `- This request runs again and again. The run before this one is the graph ${workGraph(last.id)}: \`msh -g ${workGraph(last.id)} status\` shows what it did. Look back, without changing it, if the user should hear only what is new.
` : ""}`;
}

/** 폴더 없이 맡긴 일. */
const LOOSE = `- The user gave no folder. You start in an empty folder that the app keeps for this request, and the user takes what they want from it. Put every file the user should get there, with names they will understand at a glance. Prefer Markdown for text, CSV for tables, PNG or SVG for pictures. Keep notes and other working files in a subfolder.
`;

/** 여러 저장소나 폴더에 걸친 일. */
const spanning = ([first, ...rest]: string[]) => `- This work may span these folders:
${[`${first} (you start here)`, ...rest].map((folder) => `  - ${folder}`).join("\n")}
  Make one plan for all of them. Set each node's cwd to the folder it works in. Paths and globs in the plan are relative to the first folder, so write ../ paths to reach the others. Before planning, read the AGENTS.md or CLAUDE.md of every folder you will change.
`;

/** worktree에서 일할 때. */
const parted = (repos: string[]) => `- You work in a separate copy (a Git worktree) made for this request, with the user's uncommitted changes in it. The user puts the result into their own folder from the app, so leave your changes in the files: do not commit, switch branches or push unless the user asks.
- Do not edit the user's own folder: ${repos.join(", ")}. If something Git ignores is missing in the copy (build output, data), make it again, or copy it from there.
`;

/** 사용자의 폴더에서 고칠지 worktree로 옮길지 리드가 정할 때. busy: 그 폴더에서 바로 고치고 있는 다른 작업. */
export const choosing = ({ files, more, busy }: { files: string[]; more: number; busy: string[] }) => `## Where to work

You are in the user's own folder. The user leaves it to you whether this work happens here or in a separate copy (a Git worktree).
- Stay here if no file changes (a question, research, a review), or if the change is small and soon done. The user sees it at once and has nothing to put in place afterwards. Leave your changes uncommitted, keep the changes that were already there, and do not switch branches or push unless the user asks.
- Use a worktree if the change is large or takes long, if it could leave the folder broken on the way, or if you would edit files that the user or other work is changing too. It starts from the folder as it is now, uncommitted changes included, and the user puts the result into their folder from the app.
- Right now: ${files.length ? `the user has uncommitted changes in ${files.join(", ")}${more ? ` and ${more} more` : ""}` : "the user has no uncommitted changes"}. ${busy.length ? `Other work is running in this same folder: ${busy.map((title) => `"${title}"`).join(", ")}. If you will change any file, use a worktree.` : "No other work from the app is running in this folder."}
- To use a worktree, run \`msh worktree "<why, in one short sentence in the user's language>"\` before any file changes and before any step starts, then end your turn. The app starts you again in it, and the plan you made stays. If the user looks over the plan first, run it before you end that turn, and tell them. To stay here, just go on.`;

/** 리드의 부탁대로 worktree로 옮겼을 때. */
export const moved = ({ folders, trees = [] }: Pick<Record_, "folders" | "trees">) => `## Where you work now

As you asked, the app made a worktree, and you are in it: ${placesOf({ folders, trees })[0]}. Do the rest of this work there. Paths you saw before in the user's own folder have their counterpart here.
${parted(trees.map((tree) => tree.repo))}`.trimEnd();
/** 옮긴 뒤에 사용자가 따로 한 말이 없으면. */
export const MOVE_ON = "Go on with this work from where you stopped.";

/** 원래 폴더도 그새 같은 곳이 바뀌어 넣지 못했을 때. */
export const clashing = (files: string[]) => `The user wants to put this work into their own folder, but they changed the same places there in the meantime. Those files in your copy now hold both versions between conflict markers:

${files.map((file) => `- ${file}`).join("\n")}

Work out what each side meant and keep both. If a file has no markers (it is binary, or one side deleted it), decide which side it should follow. Leave no conflict marker behind, then check the result the way this work was checked before. No new msh graph is needed. End with one or two sentences, in the user's language, on what you kept.`;

const withSkills = (skills: string[]) => `- The user chose these skills for this work: ${skills.join(", ")}. msh skills list says what each is for. Give each one, with \`skills: [name]\` on the node, to the steps it helps and to no others. The other skills on that list may be used too, where a step needs one.
`;

/** 비용 상한이 있을 때. 얼마가 남았는지는 말하지 않는다: 리드는 알 수 없고, 닿으면 앱이 사용자에게 묻는다. */
const LIMITED = `- The user set a cost limit on this work. It counts what you and your own subagents use, so leave \`runner\` out of the graph and start no other agent program. Plan only the agent steps the work needs.
`;

/** 계획을 먼저 보기로 했을 때. */
const PLAN_ONLY = `- The user wants to look over the plan before any work starts. If anything will be changed or made, however small, make the plan and run only msh plan, then end your turn: do not run msh run, claim a step or edit files. In one or two sentences, in the user's language, say how you split the work. The app starts you again when the user agrees or asks for changes.
`;

export const followUp = (text: string, { review, makes }: Record_) => makes ? `The user wrote in the mshr desktop app about the new skill:

${text.trim()}

Change the draft to match. If they already saved it, write the changed one as a new draft under another name.
${SKILL_RULES}` : `The user wrote in the mshr desktop app:

${text.trim()}

${review ? `The user has not agreed to the plan yet. Change the plan to match, then stop again:
${PLAN_ONLY}` : ""}If this only needs an answer, answer it. If it needs work, pick the way by its size again: one step you do yourself, or more when it is worth a graph. Add it to this request's msh graph (msh patch, or a new msh plan once the graph is finished) so the user can follow it. End with a short report in the user's language.`;

/** 사용자가 계획대로 시작하라고 했다. */
export const AGREED = "The user looked over the plan and agreed to it. Start the work now, and lead it to the end.";
/** 멈춘 일을 이어서 하라고 했다. */
export const GO_ON = "Continue this work from where it stopped. If it has an msh graph, check msh status first.";
/** 사용자가 태스크를 다시 돌렸다. 그래프에는 앱이 이미 적었다. */
export const rerunning = (ids: string[]) => `The user pressed "Run again" in the mshr desktop app for: ${ids.join(", ")}. msh has already put ${ids.length > 1 ? "these steps" : "this step"} back in the graph, so do not rerun ${ids.length > 1 ? "them" : "it"} again. Check msh status, then lead the graph to the end: hand out steps that become ready, wait for the rest (if the graph is on hold, msh run continues it), and end with a short report in the user's language on what changed.`;
