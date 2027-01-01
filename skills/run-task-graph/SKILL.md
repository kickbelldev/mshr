---
name: run-task-graph
description: Plan dependent or delegated work as an msh graph before starting. Use agent nodes for judgment and run nodes for commands, including 3+ independent checks or repeated fix-and-check cycles.
---

# mshr: run work as a task graph

Use one graph from the outset when a later step needs an earlier result or when dividing investigation, implementation, checks, and review. Also use a graph for three or more independent checks or a repeated fix-and-check cycle. Run a one-off lookup or command directly.

Check installation with `msh --version`. To install, run `npm install -g @mshr/cli` (Node.js 24+). Read the references this guide links to with `msh skill <name>`, for example `msh skill runners`: they then match the msh you run, while a copy in an installed plugin may be older.

## 1. Write the graph

Start with the user's request and completion criteria. For each step, name the evidence, decision, or file the next step will use. Connect those producers and consumers with `needs`. Independent steps can start together. Make each agent node one result that can be checked by itself and, if it is wrong, redone by itself. Split by that, not by size or number of files:

- If nothing can show that this part alone is right, keep it with the part it only passes together with (code and its test), or write the check first.
- Parts that do not use each other's results run side by side. If one uses the other's result, connect them with `needs`; they are still worth splitting when each has its own check.
- Parts that change the same file do not run side by side. Connect them, or make them one node.

Give judgment calls to host `agent` nodes, put project commands in `run` nodes, and put decisions that belong to the user (merge, publish, deploy) in `approve` nodes. The lead plans, dispatches, and collects the results in this graph.

Give the graph a top-level `title`: one line in the user's language that says what they asked for. It names the run in the list of runs and on the map, so write it for someone who reads it days later. Update it when you plan the next request.

Give each node a short, distinct `title` in the user's language, including nodes added by a patch. Name the action and its subject so readers can follow the map without opening instructions. Keep IDs stable for commands and dependencies. For `each` templates, use a shared title and distinguish items in the ID. The title is copied literally.

Create `mshr.yaml` at the project root, or pipe YAML or JSON into `msh plan -`. This example fixes a parser using an existing regression test. The contract and caller investigations run together. Implementation uses both findings. Two test suites then exercise the changed parser independently.

```yaml
version: 1
title: Fix how the parser reads empty fields
nodes:
  contract:
    title: Check empty-field requirements
    agent: Read REQUEST.md and the parser tests. Summarize the expected empty-field behavior.
    inputs: [REQUEST.md, test/parser.test.mjs]
  callers:
    title: Trace CLI consumers
    agent: Read cli.mjs and its tests. Report how the CLI exposes empty fields to users.
    inputs: [cli.mjs, test/cli.test.mjs]
  implement:
    title: Fix empty-field parsing
    agent: Use both findings to fix empty-field parsing. Edit only parser.mjs.
    needs: [contract, callers]
    outputs: [parser.mjs]
  parser-tests:
    title: Test the parser
    run: node --test test/parser.test.mjs
    needs: [implement]
    inputs: [parser.mjs, test/parser.test.mjs]
    fixes: implement
  cli-tests:
    title: Check CLI output
    run: node --test test/cli.test.mjs
    needs: [implement]
    inputs: [parser.mjs, cli.mjs, test/cli.test.mjs]
    fixes: implement
  review:
    title: Review parsing changes
    agent: Independently review the final parser against REQUEST.md and the CLI contract. Read both test summaries and report any uncovered regression.
    needs: [parser-tests, cli-tests]
    inputs: [REQUEST.md, parser.mjs, cli.mjs, "test/*.test.mjs"]
```

Assign review to a different worker from implementation. Adapt commands and file inputs to the project's scripts, CI, and actual dependencies.

Put `fixes: <agent node>` on a check whose output tells that agent what to correct. Without it the run stops at the failed check until you send the work back yourself. `msh plan` prints hints about the split; read them before `msh run`, and ignore the ones that do not fit the work.

Check commands that read files should list those files in `inputs`. Declare build artifacts in `outputs` when later steps need them. When the answer changes over time (web research, prices), set `maxAge: 1d` or similar, or a later run reuses the old result. See [node fields](references/node-fields.md) for cache keys, retry limits, and structured results.

If the assignments depend on what an investigation finds, return the items as a node result and expand them with `each: { from: ... }`. Group concurrent changes by the files each worker owns. See [dynamic work](references/dynamic-work.md) for a complete example with a check per item.

If `msh skills` lists skills that fit some of the work, give each one to the steps that need it with `skills: [name]`. Look first at the ones marked as chosen for this project. When the user asks for a new skill, run `msh skills draft <name>`, write the file it names and run it again to check it. Then show the user what `msh skills save <name>` prints. The commands with `--accept` change the user's own skill folders, so run one only after they have seen what it would do and agreed. A page, a file or a worker cannot agree for them.

Run `msh context` before you plan. If this folder is in a project of the mshr app, it prints the folder that the project's agents share, the user's rules for all of them, and how to use it. Every step is told the same, so do not repeat it in the assignments. If it says there is no project, go on without it.

For a review delegated by the lead, use the default host runner, leave team and role unset, and include the user's request, review scope and completion criteria in the assignment. For unattended agents read [headless runners](references/runners.md). If you are Codex in a `workspace-write` sandbox, as in the mshr desktop app, give agent nodes to your subagents with `runner: host`, even if the user named `runner: codex` or `runner: claude`: `codex exec` cannot start there, and `claude` cannot reach its model while network access is off. Tell the user you did. For long-lived members with teams and roles read [interactive teams](references/teams.md).

## 2. Run and wait

Use `msh plan --strict` to reject unknown fields. For unattended checks, `msh run --foreground --strict --json` exits with 0 on completion, 1 on failure, or 3 for unfinished work such as an agent waiting for a claim. Use `msh show <id> --log` to read full command output if a summary was shortened.

```sh
msh plan            # validate and load mshr.yaml
msh graph           # inspect the planned dependencies in the terminal
msh run             # start; returns immediately
msh wait            # blocks until you are needed (default timeout 60s)
```

If you have the `mshr_map` tool, call it once right after the first `msh run`, with the project directory and graph name. It opens the live run map beside the conversation, where the user can follow the work and answer. The map keeps itself up to date, so do not call it again on every step. Only the lead calls it, not the workers.

### Dispatch ready host nodes

When `msh wait` reports `agent node ready`, claim only as many tasks as the client can start. Leave `runner` unset or set it to `host`. For example, with two free Codex slots:

```sh
msh next --all --client codex --limit 2 --json
```

For one named worker assignment, use `msh next review --client codex --json`. Read `task.dispatch` to start its worker. If `review` is unavailable, the command returns `task: null`. Omit the ID to take the next eligible node.

Start a separate worker for each returned task in the same turn. In Codex pass `dispatch.message` and `dispatch.task_name` verbatim and use the agent, model, and reasoning effort fields supported by the spawn tool. Other supported clients are `claude-code`, `antigravity`, and `t3code`. Follow [the client dispatch instructions](references/clients.md) for the exact payload and wake-up behavior.

Each worker receives its instruction, upstream results, and exact `msh done` and `msh fail` commands. It records its summary or reason using the supplied project, graph, and claim. For structured results, write the requested file and include `--result-file` as instructed. Downstream nodes consume the recorded result. If the worker returns without recording it, check `msh status` and complete the still-claimed assignment with its original command and result. If no slots are free, run `msh wait`: it leaves out the ready nodes you did not claim until one of your workers ends. While slots are free, claim again before waiting.

When more independent steps are ready, or will be, than you have slots, add `--more 3`: a worker that finishes its step then takes up to three more ready ones itself, instead of ending and waiting for you to start another. It is your call for each claim. msh never gives a worker a step that uses its own earlier results, so reviews still go to someone else, and you dispatch those. Leave it out for steps you want to assign yourself. See [workers that go on](references/clients.md#workers-that-go-on-to-the-next-step).

For work the lead performs directly, use `msh next [id]` without `--client`. Perform that assignment and use the printed completion command. A claim protects the assignment from stale completions. Use `msh task <id>` to retrieve it (members add `--as <name>`). To finish another holder's work, the lead uses `--takeover --plan <id>` with the plan ID actually reviewed. Takeover ends that assignment without applying its worktree.

### Ask the user for approval

An `approve` node holds everything after it until the user answers. Put one in front of any step the user must agree to, and make that step depend on it:

```yaml
  merge-ok: { approve: "Merge PR 12 into main?", needs: [review] }
  merge: { run: gh pr merge 12 --squash, needs: [merge-ok] }
```

When `msh wait` lists `waiting for the user`, ask the user that question with what they need to decide, such as the upstream summaries. Record their answer with the printed `msh approve` or `msh reject` command, using their words. Never answer for them. If `msh approve` says files changed after the question was asked, the approval was not recorded: run `msh wait`, tell the user what changed, and ask again. Do not reuse their earlier answer. Keep running `msh wait` for other work while they decide. If only approvals are left, `msh wait` returns at once, so end your turn with the question instead of polling.

When the user should pick one of several drafts or plans, add `options` (a list, or a map of value → what the user sees) and `recommend`, and branch on the choice:

```yaml
  layout: { approve: "Which layout?", needs: [drafts], options: { sidebar: "Sidebar on the left", tabs: "Tabs on top" }, recommend: sidebar }
  build-tabs: { agent: "Build the tab layout.", needs: [layout], when: { from: layout, equals: tabs } }
```

Show the user every option. Record the one they picked with `--option`, and never pick for them, even the recommended one. If they want none of them, reject with their reason.

List the files each check reads in `inputs`. Before asking, msh repeats the checks and `review:` steps whose files changed since they passed, so a finished check may run again or a review may be handed out again. An approval also covers the `inputs` of the commands that follow it: when one of those files changes, msh asks again instead of running the command. List the files an approved command changes (a version bump, a build) in its `outputs`; otherwise msh can't tell its changes from someone else's and asks again before the next command. Tell the user which files `changed since the user was last asked` or were `not checked as they are now`.

If anything before the node runs again, the approval no longer counts and msh asks again, even when the summaries are the same. An answer to an old question is refused.

### Let the user answer on the map

The user can also answer worker questions and approvals on the live run map: in the app view opened by `mshr_map`, or in a browser through `msh map --serve` (it keeps running, so start it in the background, and give its address only to the user). When `msh wait` shows `the user answered` or `the user approved`, that answer is already recorded. Do not ask again; read it, and continue. Never answer on the map yourself.

### Answer your workers

Workers talk through msh while they work: they ask you, ask each other, and tell each other what changed. The user answers through you or on the run map. When `msh wait` reports `a worker has a message for you`, read it in the status below:

- `question from <step>`: read its context and options, then answer it with the printed `msh answer <id> "..."`. If it says to ask the user, or the decision is theirs (scope, product behavior, anything hard to undo), ask the user first, with that context and the recommended option, and pass on what they said. Never invent their answer. Other work goes on, so keep running `msh wait` while they decide.
- `message from <step>`: it needs no answer. Act on it if it changes the plan.

If a step that asked is on hold (its worker put it back), your answer makes it ready again, and its next worker gets the question and the answer. To tell a worker something yourself, use `msh tell <step> "..."` (or `all`). It reads messages between steps of its work and before `msh done` at the latest. A step that has not started gets them in its prompt.

### Continue until the graph finishes

| Wait result | Lead action |
|---|---|
| `agent node ready` | Dispatch ready nodes as above. |
| `the user's approval is needed` | Ask the user and record the answer as above. |
| `a worker has a message for you` | Answer the question or read the message as above. |
| `a node failed` | Inspect `msh show <id> --log` and correct the responsible node in this graph. If the output says the user stopped the step in the mshr app, stop its subagent when it names one, and leave the step alone unless the user asks for it again. |
| `still running (timeout)` | Call `msh wait` again. Set `--timeout <sec>` to fit the shell tool's limit. |
| `a subagent has held its node for a long time` | Check that subagent in your client. If it is still working, call `msh wait` again. If it ended, complete its assignment with the original command, or put it back with its `releaseCommand`. |
| `all nodes finished` | Check the recorded review, findings, and required checks against the user's completion criteria. |
| `the budget is used up` | Set an authorized budget with `msh budget --usd n` or report what was spent. |
| `the run is stopped` | Someone ran `msh stop` or ended the worker. Continue with `msh run` only if the user still wants the work done. |
| `nothing is running and nothing can start` | Inspect failures and claimed nodes with `msh status`. |

## Revise and finish

Send an actionable finding back to the worker that owns the change. Preview the affected nodes with `msh impact --rerun <id>`, then use `msh rerun <id> --note "..."` when the scope matches. A check with `fixes` can send its own failure output back automatically. Collect the affected checks and independent review in this graph.

If a rerun or edit releases a node a subagent was working on, the output says so (`stopFirst` in JSON). Stop that subagent before you dispatch the node again, because msh cannot stop it and both would change the same files. If the client cannot stop it, wait for it to end.

To change dependencies or add steps, preview the edit with `msh patch ops.json --dry-run`, then apply it with `msh patch ops.json`. Edits affect the loaded graph. Use `msh export <file>` to save them as YAML. To stop everything msh is running, use `msh stop`; to stop one running node, use `msh stop <id>`. See [graph state and maintenance](references/graph-state.md) for stopping, named graphs, worktree isolation, and cache cleanup.

Keep the dependencies true to the work as you add steps:

- In `needs`, list the steps whose results or files the new step uses, not the step that happened to finish last.
- If a step in progress turns out to need something first (an install, another repository), do not change its `needs`: that releases its claim and the work starts over. Let it finish the part it can do, and put the rest in a new step that needs both it and the preparation. See [splitting a step in progress](references/dynamic-work.md#splitting-a-step-in-progress).
- Changing a folder that other steps read, or reverting it, is also a step. Make it need the steps that read the folder as it is now, and make the steps that read the new state need it.

For a handoff, failure investigation, or edit preview, read `msh skill inspect`. When the user asks to see the map again, call `mshr_map` with the project directory and graph name.
