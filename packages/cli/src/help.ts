import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mshCommand } from "@mshr/core";
import { UsageError } from "./input.js";
import { CLIENT_NAMES } from "./connectors.js";

// 플러그인용 단일 파일 번들(plugin/lib/msh.mjs)에서는 빌드 때 버전을 넣는다.
declare const __MSH_VERSION__: string | undefined;
export const VERSION: string =
  typeof __MSH_VERSION__ === "string"
    ? __MSH_VERSION__
    : JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/** Resolve guides from the npm package, plugin bundle, or source checkout. */
export function skillPath(part?: string): string {
  const missingSection = () => new UsageError(`no skill section "${part}" (see ${mshCommand("skill")} --help)`);
  if (part && !/^[a-z][a-z0-9-]*$/.test(part)) throw missingSection();
  const file = part === "inspect"
    ? "inspect-task-graph/SKILL.md"
    : part ? `run-task-graph/references/${part}.md` : "run-task-graph/SKILL.md";
  for (const base of ["../skill/", "../skills/", "../../../skills/"]) {
    const path = fileURLToPath(new URL(base + file, import.meta.url));
    if (existsSync(path)) return path;
  }
  throw part ? missingSection() : new UsageError("SKILL.md not found in this installation");
}

function buildHelp(version: string): string {
  return `msh ${version}: task graph runtime for AI agents

Plan
  msh init                     create .mshr/ state directory
  msh plan [file|-] [--replace] [--strict]   validate and load a graph (YAML or JSON, default mshr.yaml)
                               --strict rejects fields msh does not know
  msh -g <name> <command>      work on a named graph (several graphs side by side; or export MSHR_GRAPH=<name>)
  msh -C <dir> <command>       work on the project at <dir>, ignoring MSHR_ROOT/MSHR_GRAPH from the environment

Edit (applied atomically; only changed nodes and their descendants re-run)
  msh add <id> --run "cmd" | --agent "text" | --approve "question" [--needs a,b] [--inputs glob]... [--outputs glob]...
               [--runner claude|codex|host|<name>] [--model fast|default|deep|<name>] [--web] [--max-age 30m|12h|7d]
               [--skills a,b]
               [--team t] [--role r] [--review role]
               [--retries n] [--fixes node]... [--cwd dir] [--timeout sec]
               [--env-inputs NAME]... [--fingerprint exit] [--replace]
               [--option "..."]... [--recommend n]   with --approve: the choices the user picks from, and the one you suggest (1 = first)
  msh rm <id>...               remove nodes (a running one is stopped)
  msh dep <id> --needs a,b     set dependencies (--needs "" to clear)
  msh budget [--usd n] [--runs n] [--clear]   show or set the cap on headless agent runs (cost, count)
  msh rerun <id>... [--note s] run again, ignoring the cache; --note gives an agent node
                               feedback for the retry (e.g. why the last attempt failed)
  msh patch [file|-] [--dry-run]   apply a YAML or JSON list of add, replace, rewire, remove, or rerun ops
                               --dry-run previews the changes to the loaded graph

Run
  msh run [--foreground] [--strict]   evaluate the graph; ready nodes run in parallel
                               --foreground --strict exits 0 on completion, 1 on failure, 3 if incomplete
  msh stop                     stop everything msh is running and hold the graph; msh run continues it
                               (members and subagents keep their nodes; stop those yourself)
  msh stop <id>...             stop only these running nodes; they count as failed until msh rerun or msh run
  msh wait [--timeout 60]      block until the agent is needed (a node to hand out, a failure, a worker's question, ...)
  msh next [id]                claim one ready node for the lead to perform
  msh next [id] --client <client> --json   get one worker assignment in task.dispatch
  msh next --all [--client ${CLIENT_NAMES}] [--limit N] [--more N]   claim ready nodes up to your free slots
                               start one worker per returned dispatch; each worker records its own result
                               --more lets each worker take up to N more ready nodes on its own as it finishes
                               --subagent TYPE or --subagent fast=TYPE,deep=TYPE,default=TYPE (each tier optional)
                               T3 Code: --provider <id> selects the child provider; --workflow includes the full model selection
  msh done <id> --claim <token> [--summary s | --file f] [--output file] [--result json | --result-file f] [--next]
                               finish a node you claimed (msh next and msh work print the exact command)
                               --next (a worker the lead started with --more): then get the next ready node; waits up to 60s for one
  msh fail <id> --claim <token> [--reason s | --file f]
  msh approve <id> --ask <ask id> --answer "..." | --file f   record that the user approved (msh status prints the exact command)
                               --option "<choice>" when it asks the user to pick one: the choice becomes the node's result, for when
  msh reject <id> --ask <ask id> --reason "..." | --file f    record that the user did not; with fixes, that node runs again with the reason
  msh ask lead|user|<step> "question" --claim <token> [--wait [--timeout 90] | --hand-back]   (a worker) ask while working on a step
                               [--context "..."] [--option "..."]... [--recommend <n>]   what the answer depends on, the choices, and the one you suggest (1 = first)
                               user: the user answers on the run map, or the lead asks them and passes on the answer. A question to a step nobody works on goes to the lead
                               --hand-back puts the step back; it is handed out again, with the answer, once someone answers
  msh tell lead|all|<step> "text" --claim <token>   (a worker) tell without waiting. The lead uses it without --claim
  msh answer <message id> "text" [--claim <token>]   answer a question (the lead without --claim)
                               --later (a worker): you cannot answer yet; text says what it depends on. The question stays open until you answer; if you end first, it goes to the lead
  msh inbox [--claim <token> [--wait]]   unread messages and the steps being worked on now; without --claim, everything sent to the lead
  msh hand-back <id> --claim <token>   stop waiting for an answer and put the step back until it is answered
  msh done|fail <id> --takeover --plan <id> ...   finish a node yourself without its token (a failed node, or someone else's)

Org (teams own features; members are interactive agent sessions in a team, with roles)
  msh team add <name> [--owns glob]... [--runner r]   msh team rm <name>
  msh team merge <name> --into <t>   owns, nodes and members move to t (work in progress kept)
  msh assign <node> --team t [--role r] | --lead      route an agent node
  msh members up --team t --role r[,r2] [-n 1] [--agent claude|codex|"<cmd>"]
               [--term tmux|cmux|herdr|orca|./adapter.mjs]
  msh members [down [--team t] [name...]]
  msh move <member> --team t [--role r]   (after its current node, if busy)
  msh org                      teams, members, workload and signals for the lead
  msh note --role r "text"     (or --file f for long text) share a convention/decision with everyone in role r (msh notes --role r)
  msh ask --role r "question" [--as me] [--wait]   ask a member with role r in another team
  msh work --as <member> [--session id] [--team t --role r]   (inside a member session) wait for and claim your next node
                               (msh-started terminals carry their session in MSHR_SESSION; otherwise pass the --session msh work printed)
  msh task <id> [--as <member> --session id] show a node's task again (with your finish command if you hold it)
  msh task <id> --claim <token>   print the whole task of that assignment (subagents run this first)
  msh release <id>...          put claimed nodes back in the queue
  msh release <id> --claim <token>  release only that assignment
  msh unlock --corrupt-worker  clear only a damaged worker.pid after confirming all workers stopped
  msh unlock                   clear stale locks and worker records; first confirm any remote worker has stopped
  msh worktrees [clean]        list worktrees kept because their unapplied work could not be saved; clean retries them
                               (only those: live members and runs are not touched)
  msh gc [--dry-run] [--kept] [--days 7]   prune old cache entries, stale run files, and orphaned git refs
                               (--kept also removes refs/mshr/kept/*, the saved unapplied work)

Setup
  msh setup [client]... [--dry-run]   once per computer: install or update the mshr plugin in the apps found here
                               (Claude Code, Codex / ChatGPT desktop, Antigravity). A plugin you turned off stays off
  msh skill [inspect|teams|clients] [--path]   read the run guide, inspection guide, or a reference
                               references: teams, clients, node-fields, dynamic-work, runners, graph-state
  msh skills                   every skill on this computer: shared ones (.agents/skills), those in one agent's own folder, and plugins'.
                               Give one to an agent node with skills: [name]
  msh skills gather [name...] [--keep shared|claude-code|codex] [--accept <code>]
                               keep one original in .agents/skills, which Codex and others read, and link it for Claude Code.
                               Shows what it would move; --accept (printed there) then does exactly that. Replaced copies are backed up
  msh skills draft <name>      write a new skill: prints where, then checks it. Agents do not see it until the user saves it
  msh skills save <name> [--to personal|project|repo] [--accept <code>]   show a draft; --accept saves exactly what was shown
  msh context                  the folder this project's agents share (made in the mshr app): its AGENTS.md, its files, and how to use it.
                               Read and write the files in it as usual; notes link to each other as [[name]]
  msh context links <name>     what a note links to, and which notes link to it
  msh context rename <name> <new name>   rename a file there and change the links to it
  msh worktree "<why>"         (the lead of work started in the mshr app, when the app leaves the choice to you) do this work in its own
                               Git worktree, not in the user's folder. Then end your turn: the app starts you again there
  msh connect [${CLIENT_NAMES}] [--replace]   once per project: write the client's subagent definitions there and print how to
                               hand nodes to them (the Claude Code and Antigravity plugins already include them)
  msh connect t3code --workflow [--replace]   EXPERIMENTAL: install a T3 Code workflow that drives the graph without a lead
  msh mcp                      serve msh as a local MCP server on stdio (desktop apps), with the run map as an app view
  msh projects                 projects where msh was used lately, with the graph last used there

Inspect
  msh resume                   read the current handoff and suggested next action
  msh doctor                   check changed files against inputs and inspect cache risks
  msh impact --rerun <id>      preview which nodes a rerun would affect
  msh status                   one-screen summary
  msh show <id> [--log]        node details / raw output
  msh why <id>                 why a node ran or used the cache last time, and whether the next run will rerun it
  msh graph                    Mermaid flowchart with node status
  msh map [--out file|-] [--open]   write the run map (graph, timeline, attempts) as one HTML page
  msh map --serve [--open]     serve the live map on this computer; the user can answer questions and approvals on it (runs until stopped)
  msh export [file]            write the current graph (after edits) as YAML

Most commands accept --json. msh <command> --help shows just that command.`;
}

export const HELP = buildHelp(VERSION);

/** msh <command> --help: HELP에서 그 명령 줄(과 이어지는 줄)만. */
export function helpFor(command: string): string {
  const lines = HELP.split("\n");
  const picked: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!new RegExp(`\\bmsh ${command}\\b`).test(line)) continue;
    picked.push(line);
    while (i + 1 < lines.length && /^ {6,}\S/.test(lines[i + 1]!) && !/^\s+msh /.test(lines[i + 1]!)) picked.push(lines[++i]!);
  }
  if (picked.length === 0) return HELP;
  return [...picked, "", "  global: -g <name> (named graph, or MSHR_GRAPH), -C <dir> (project folder), --json, --help"].join("\n");
}
