# How mshr works

This page explains how mshr behaves and how its parts fit together. It is a short English version of the [design document](design.md), which is in Korean and also covers every invariant and the module that owns each piece of state. For the fields you can write in a graph, see the [graph file reference](graph-file.md).

## The idea

Most task graph tools for agents are to-do lists: the agent takes an item, does the work itself, and updates the status. mshr runs the graph.

- **Ready nodes start right away.** A node starts as soon as everything it needs is done. It doesn't wait for a whole stage to finish.
- **The runtime does what needs no judgment.** msh runs shell commands, tests and builds itself. Only the steps that need judgment go to an agent.
- **Results are cached by content.** If a node runs again and its output is the same, the nodes after it don't need to run again.
- **Plans change through small edits.** An agent adds, removes or reconnects nodes without rewriting the whole graph.
- **Agents get summaries.** The full log is there when someone asks for it.
- **It isn't tied to one agent.** msh never calls a model API itself. It hands work to the agent that called it, or starts another agent's command-line tool.

## The basic loop

The agent that writes the graph and drives it is called the **lead**.

1. The lead writes `mshr.yaml`, then calls `msh plan` to check and load it and `msh run` to start it. A background worker runs every ready `run` node in parallel.
2. The lead calls `msh wait`, which returns only when there is something for the lead to do: an agent node is ready, the user's approval is needed, something failed, a worker asked a question, or everything is finished.
3. The lead takes a ready agent node with `msh next` and does it itself or gives it to a subagent. Other nodes keep running in the meantime.
4. Whoever did the work finishes it with the `msh done` command that `msh next` printed. The nodes after it start.
5. After a failure, the lead reads the output with `msh show` and changes the graph if needed, for example with `msh patch`.

The worker exits when there is nothing left for it to run, and starts again when a node is finished.

## Node states

```
run node       pending → ready → running → succeeded or failed
agent node     pending → ready → claimed → succeeded or failed
approve node   pending → ready → succeeded or failed (the user's answer)
```

An agent node with a headless runner goes through `running`, like a run node, because msh starts that agent itself.

There are three other outcomes:

- `cached`: the node had a matching earlier result, so it didn't run. This counts as success.
- `blocked`: a node it needs failed. Nodes that don't depend on the failure keep running, and an `optional` node's failure blocks nothing.
- `skipped`: its `when` condition was false, or every node it needed was skipped. Later nodes treat this as success.

A failed check can send work back. With `fixes`, a failing check reruns the upstream node that can fix the problem and attaches the check's output. This stops at the retry limit, or earlier if the check fails twice with the same output.

## Caching

Before running a node, msh computes a key from its definition, the content of its `inputs` files, and the output of the nodes it needs. If there is a successful result with the same key, msh reuses it.

- A `run` node is cached only if it declares `inputs`. Without them, msh can't tell what changed, so the node always runs. A command that follows an approval is the exception: it succeeds once per approval and isn't repeated until the user approves again. This covers commands right after the `approve` node and commands linked to it only through other commands.
- A `run` node's output is its exit code and log, or only the exit code with `fingerprint: exit`. An agent node's output is the summary it was finished with, plus the state of the project's files as Git sees them.
- If an input file changes while a `run` node is running, the result is recorded but not cached.
- With `outputs`, the content of the produced files counts as output too. If those files were deleted or edited, a `run` node runs again. An agent would not write the same files twice, so edits to an agent node's files are kept as its result and only the later nodes run again. When the agent does run again for another reason, its prompt names the edited files and asks it to keep the edits. The cache doesn't store or restore the files themselves.
- A later node may change the files an earlier node made (write a draft, then improve it). msh records what each node changed in them, so those changes don't make the earlier node look edited and neither node runs again. Once an agent has changed a command's file, edits you make to it are kept too: the command doesn't make the file again unless its own inputs change, it has no `inputs`, or you rerun it. If the earlier node makes the files again, the later one runs again too, even when it has a cached result.
- With `maxAge` (agent nodes), a result older than that is not reused by a new run, for work whose answer changes over time, like a web search. A new run is `msh run` or `msh plan` after every node has finished. A run that stopped or failed halfway keeps the results it already has, however old they are.
- Approvals are never cached. If a node before the approval runs again, msh asks the user again, even if the output is the same. A passed check, a review and an approval all count only for the files as they were:
  - Before asking, msh repeats the checks and `review:` steps whose files changed since they ran. Finished agent work isn't handed out again.
  - An approval covers the files listed in `inputs` or `outputs` of the approval and the nodes before it, the files a review looked at, and the `inputs` of the commands that follow it. If one of them changes before the user answers, the approval isn't recorded and msh asks again. If one changes later, the approved command doesn't start until the user approves again. Changes made by the approved steps themselves don't count: for a command, those are the files in its `outputs`. If another file changes while a command without `outputs` runs, msh can't tell who changed it. It asks before the next command starts, and after the user approves it goes on without repeating finished commands.

`msh why <id>` shows why a node ran or used its cached result.

## Assignments

Taking an agent node creates an **assignment** with its own token. Finishing the node takes that token.

- **A result has to match its schema.** If a node declares its result as a JSON Schema, msh checks the JSON before recording it. An agent whose result doesn't match is told what is wrong and hands it over again.
- **A late result can't overwrite a newer one.** If the node was handed to someone else or the graph changed in the meantime, the old token no longer works and nothing is recorded.
- **`msh run` doesn't take work away.** Someone holding a node keeps it, unless running the nodes before it again gives a different result.
- **Subagents have no time limit.** msh can't tell whether one is still alive, so it doesn't take the node back. It tells the lead when a subagent has held a node for 10 minutes, then 20, 40 and so on.
- **msh can't stop your app's subagents.** When an assignment ends early, msh tells the lead to stop the old subagent before handing the node out again.

The lead can finish a node without its token by using `--takeover` with the ID of the plan it reviewed.

## Who does the agent nodes

- **The lead or its subagents** (the default). For Claude Code, Codex, Antigravity and T3 Code, `msh next --all` prints what the lead needs to start one subagent per node. With `--more <n>`, each subagent may take up to n more ready nodes when it finishes one. msh never gives it a node that uses its own earlier results, so it can't review its own work.
- **Headless runners.** With `runner: claude` or `runner: codex`, msh starts that agent's command-line tool, up to three at a time by default. You can define your own runner with any command. A `budget` limits how many of these runs msh starts and what they cost.
- **Members.** For larger work, the lead can set up teams that own parts of the code, and start interactive agent sessions that take nodes for their team and role. They run in tmux by default; adapters for cmux, herdr, Orca and T3 Code are included. mshr doesn't decide how to organize the work. It reports problems, such as a node nobody can take, and enforces limits.

By default everyone works in the same folder. With `isolation: worktree`, members and headless agents each get a Git worktree. When a node is done, only its changes are applied to the main folder. If they conflict, nothing is applied, the node fails, and the changes are kept as a commit.

## Questions and approvals

Agents can ask questions while they work, with `msh ask`. A question goes to the lead, to the agent working on another node, or to the user. An agent can wait for the answer, or put its node back; msh then hands it out again once there is an answer.

An `approve` node asks the user directly and nothing after it runs until they answer. It can give the user several options to pick from; the choice becomes the node's result, so later nodes can branch on it. The user can tell the lead, who records the answer, or answer on the run map. msh can't verify that an answer passed on by the lead really came from the user, so answers given on the run map are recorded separately.

In the desktop app, an agent that wants to use a tool you connected to Claude Code or Codex (MCP) waits for your answer before the call runs, unless you already allowed that tool. You can refuse, allow it once, or keep allowing it for that work or project. This is so you see the call first. It is not a sandbox: an agent can also run commands.

`msh map --serve` listens only on 127.0.0.1, shows a single graph, and needs the key in the address it prints. It closes after an hour with no page open.

## Stored state

Everything is in files under `.mshr/` in your project. There is no database.

| File | Contents |
| --- | --- |
| `events.jsonl` | An append-only log of every change. The current state is always computed from it |
| `graph.json` | A copy of the current graph, for reading |
| `runs/<node>/` | Each node's log, prompt and result, what the built-in `claude` runner did (`steps.jsonl`), and why the cache was or wasn't used |
| `cache/` | Cached results |
| `graphs/<name>/` | The same files for each named graph (`msh -g <name>`) |

Work started in the desktop app is the exception: its files are in `~/.local/state/mshr/works/<id>/`, and `msh -g @<id>` opens it from any folder. By default the agent decides where to work: a question or a small change happens right in your folder, and a larger one in a Git worktree of its own, starting from your folder as it is. You can also choose always or never. If the project has a setup command for that folder, such as `pnpm install`, the app runs it in the new worktree before the agent starts. Work done in a worktree reaches your folder only when you apply it, or you can put it on a branch.

Because the state comes from the log, you can pick up with `msh run` after a crash. The next worker first ends any commands the old one left behind (on Windows, msh doesn't track these, and inside a macOS sandbox it can't verify them, so it leaves them running).

Changes are made under a lock, so several msh processes on one computer can share a project. Sharing `.mshr/` between computers, for example on a network drive, is not supported.

## Packages

mshr is written in TypeScript for Node.js 24 or later, as a pnpm monorepo.

| Package | Role |
| --- | --- |
| `@mshr/core` | The graph model, validation, edits, scheduler, cache and stored state. All rules about what may run are here |
| `@mshr/project` | What outlives a single graph: projects and their folders, works started from the app and their worktrees, scheduled work, and where skills live. It builds on the core, and the core does not know about it |
| `@mshr/settings` | The settings a person chooses: the list of items, their initial values, and whether the global or the project's value wins. It knows folders, not projects. Used by the desktop app, not on npm |
| `@mshr/cli` | The `msh` command and the MCP server |
| `@mshr/ui` | The run map, for both `msh map` and MCP Apps |
| `@mshr/desktop` | The desktop app (preview, not on npm). Rust and gpui draw the window. A separate Node.js program decides what it shows, and keeps running after the window closes while there is work to look after or a schedule to wait for. On macOS it also starts at login while a schedule is waiting |
| `@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code` | Client connectors: how to hand a node to that client's subagents, and their definition files |
| `@mshr/term-cmux`, `@mshr/term-herdr`, `@mshr/term-orca`, `@mshr/term-t3code` | Terminal adapters for member sessions |

The CLI, the MCP server, the run map and the plugins all use the core for these rules, so the same request gives the same result from any of them.
