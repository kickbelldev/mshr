# mshr: agent nodes as subagents of your client

Read this when you run inside a client that has subagents (Claude Code, Codex, Antigravity) or inside T3 Code and want to delegate agent nodes.

For parallel work, claim ready host nodes together and start a subagent of your client for each assignment. Each subagent records its own result with `msh done` or `msh fail`.

Leave `runner` unset (or `runner: host`) for these nodes, so msh hands them to you instead of starting background agents.

## Loop

```sh
msh run
msh wait                                         # "agent node ready"
msh next --all --client claude-code --json       # or --client codex | antigravity | t3code
```

Without `--limit` this claims every ready node. If your client starts only a few subagents at a time, set `--limit` to the number of free slots. With no free slots, run `msh wait`: after you claim with ready nodes left over, it treats your slots as full and wakes you for them once one of those assignments ends. If you still have a free slot, claim again without waiting. If a spawn is refused after claiming, keep its dispatch and start it when a slot opens. The command returns `tasks`. Each task has:
- `id`, `title` (the node's title, or the first line of its instruction), `model` (the node's model tier, if any), `claim` (this assignment's token)
- `stopFirst` when an earlier subagent of this node lost its assignment before reporting: stop that one first (see below)
- `notices` when the connector could not apply the requested model or effort
- `dispatch`: how to start the subagent in your client, including a short prompt. It names the step and the command (`msh task <id> --claim <token>`) with which the subagent prints its full task, ending with the exact `msh done` / `msh fail` call it must make. In T3 Code the prompt is the full task itself

With `--all`, `--client` can be left out inside Claude Code, Codex, Antigravity or T3 Code (msh recognizes them; inside T3 Code it picks t3code) or when `MSHR_CLIENT` is set.

To delegate one named node, run `msh next review --client codex --json`. Start the worker with `task.dispatch`. If the named node is unavailable, `task` is null. Omit the ID to claim the next eligible node for that client. Plain `msh next [id]` claims work for the lead even inside a recognized client.

For batch claims in Claude Code, Codex and Antigravity, `--subagent <type>` applies one agent to every task. To choose per tier, use `--subagent fast=quick,deep=expert,default=regular` with the names registered in your client. Each key is optional. A missing tier uses the `default` entry, then the project or built-in agent. Claude model families select the corresponding tier (haiku → fast, sonnet → default, opus → deep).

Start one subagent per task, all in the same turn (one message with every call) so they run in parallel. If they fill the available slots, run `msh wait` before claiming more. The `hint` field says exactly how for your client. Downstream nodes start as soon as each subagent calls `msh done`. When slots are available, `msh wait` wakes you when the next nodes are ready, something fails, or everything is done.

Each prompt's `msh done` / `msh fail` call carries `-C <project> -g <graph>` (so it reaches this graph from any directory and environment) and `--claim <token>` (this assignment). If you took the node over meanwhile, the late call is refused and nothing is recorded. While subagents hold nodes, `msh wait` does not report the graph as idle; it waits for them. `msh status` shows the assignment as `claimed` by `<client> subagent` as soon as it is claimed. Starting the worker requires the client call below.

msh cannot see whether a subagent is still alive, so `msh wait` reports a node its subagent has held for 10 minutes, then again each time that doubles (20, 40, ...). It leaves the assignment alone: check the subagent, and keep waiting if it is still working.

If a subagent ends without calling `msh done` (the node still shows `claimed` in `msh status`), finish it yourself with the task's `claim` from the original assignment: `msh done <id> --claim <claim> --summary "<its reply>"` or `msh fail <id> --claim <claim> --reason "..."`. Always pass `--claim`: if the node was meanwhile taken over, the call is refused instead of ending someone else's work. If the node declares a result, the subagent wrote it to the path in its prompt; pass that file with `--result-file`. To hand a node back instead, run the task’s `releaseCommand` to return that assignment to the queue.

### Workers that go on to the next step

```sh
msh next --all --client claude-code --limit 3 --more 3 --json
```

With `--more <n>`, each of these workers may take up to n more ready steps on its own. Its `msh done` command carries `--next`: msh records the result, then prints the next step as a new task with its own claim. Use it when many independent steps wait for few slots. Keep n small (about 3), because a worker's context fills up with each step.

msh gives a worker only steps you would dispatch yourself (no team, role or runner), and leaves these for you:
- a step that uses the worker's own earlier results, directly or through other steps, such as the review of what it wrote
- a step with a different `model`, because a worker's model is fixed when it starts
- a step whose earlier subagent has to be stopped first (`stopFirst`)

What changes for you:
- A worker keeps its slot until it ends. `msh wait` knows this: it wakes you for the steps no worker takes, and when a slot is really free.
- Your client still shows the worker under its first step. `msh status` lists the step it took as `<client> subagent started for <first step>`, and `stopFirst` and long-claim notices name it the same way. Stop that subagent when you have to stop the step.
- If a worker ends while it holds a step it took, `msh task <id>` prints that step's done and fail commands. Its `dispatch` belongs to the first step only.
- To keep a step for yourself, claim it (`msh next <id>`) or put a team, role or runner on it.

T3 Code does not take `--more`: your thread wakes only when a child ends.

### Talking while they work

Each prompt also carries the commands to talk, with the same `-C`, `-g` and `--claim`:

| Worker command | What happens |
|---|---|
| `msh ask lead "..." --wait` | Wakes your `msh wait`. The worker gets your `msh answer`. |
| `msh ask user "..." --wait` | The same, but the user answers on the run map, or you ask them and pass on their answer. The worker adds `--context`, `--option` and `--recommend` so they can decide without seeing its work. The map shows Markdown, including local images: `--option '![Grid](/tmp/grid.png)'` lets them choose by picture. |
| `msh ask <step> "..." --wait` | Goes to the worker on that step. If nobody works on it, or that worker ends without answering, it comes to you. |
| `msh answer <id> "..." --later` | The worker cannot answer yet and says what it depends on. The question stays open; if the worker ends without answering, it comes to you with that text. |
| `msh tell lead\|all\|<step> "..."` | No answer expected, for example "I renamed parse()". |
| `msh inbox` | Unread messages, and which steps are being worked on now. |

A worker cannot be interrupted: it sees a message at its next `msh inbox`, when it waits for an answer, or when `msh done` holds it back once to show unread messages and questions it has not answered. Two workers that wait for each other both get the other's question, so they do not lock up.

`--wait` returns after 90 seconds so it fits a shell tool's limit, and the worker can wait again. If the answer takes long, the worker can put its step back with `msh hand-back`. The node then stays out of `msh next` until you answer, and its next worker starts with the question and the answer. If a worker ended while its question was open, answer it, then continue that worker in your client or run its `releaseCommand` and hand the node out again.

Headless runners (`runner: claude` or `codex`) use the same commands while they run; see [runners](runners.md#talking-while-they-run).

### When a node is taken back from a running subagent

`msh rerun`, `msh patch` and other edits, or a changed upstream result, can end an assignment while its subagent is still working. msh refuses that subagent's late `msh done`, but it cannot stop the subagent, which keeps changing files. The edit command names these nodes at once, and the next claim of the node returns `stopFirst`. Before you start the new subagent, stop the old one with your client's own control (in Claude Code, `TaskStop` with the ID the Agent call returned). If your client cannot stop it, wait for it to end. When the user stops a step in the mshr desktop app, `msh wait` returns and names the subagent to stop. A node you put back with `releaseCommand` gets no such notice, so stop a live subagent before you release its node.

## Claude Code

For each task, call the **Agent** tool with the fields of `dispatch`: `subagent_type`, `description`, `model` (when present), `run_in_background: true`, `prompt`. Put all the Agent calls in one message.

The mshr plugin ships a named subagent. If your Agent tool lists `mshr:mshr-step`, add `--subagent mshr:mshr-step` to `msh next --all` (msh cannot see which plugins this session loaded, so it never assumes). Without it, `dispatch` uses the project's `mshr-step` when `msh connect claude-code` installed `.claude/agents/mshr-step.md`, else `general-purpose`. `--subagent <type>` works the same for Codex (the tier then goes in `reasoning_effort`).

## Codex

For each task, spawn one subagent of the type in `dispatch.agent` and give it `dispatch.message` as its task, word for word. If `dispatch.model` or `dispatch.reasoning_effort` is present, set that model and reasoning effort on the spawn too. If the spawn tool takes a task name, use `dispatch.task_name` exactly: Codex encrypts the message in its records, so the name is how the desktop app knows which subagent has which task. If it takes `fork_turns`, leave it out: the subagent then starts with your conversation and does not have to work out again what you have already read. For a review pass `none`, so that it looks with fresh eyes. Spawn them all at once.

`msh connect codex` installs one agent type per model tier in `.codex/agents/` (`mshr_step`, `mshr_step_fast`, `mshr_step_deep`); without them, `dispatch` uses the built-in `worker`. Subagents inherit your sandbox, so msh must be allowed to write `.mshr/` in the project.

Inside a `workspace-write` sandbox, use subagents with `runner: host`. `runner: codex` does not work there, nor does `runner: claude` while network access is off ([why](runners.md)).

## Antigravity

Call **invoke_subagent** once with a `Subagents` array. For each task, add one entry using `TypeName` from `dispatch.agent`, `Role` from `dispatch.title`, `Workspace` from `dispatch.workspace`, and `Prompt` from `dispatch.prompt` verbatim. The selected agent definition controls the model. For a plain name, a fallback through the default entry, or the built-in fallback, `dispatch.model` records the requested tier for the lead.

`msh connect antigravity` installs one agent per model tier in `.agents/agents/` (`mshr-step`, `mshr-step-fast`, `mshr-step-deep`); without them, `dispatch` uses the built-in `self`. To use a plugin agent, pass its exact listed name with `--subagent`. An exact tier entry in a `--subagent` map uses that definition’s model and omits `dispatch.model`. Keep workspace `inherit`: msh manages worktrees per node, so do not use Antigravity's `branch`. Subagents inherit your command permissions and sandbox, so msh must be allowed to run and to write `.mshr/` in the project. If a subagent goes idle without calling `msh done`, finish the node yourself with its claim as above.

## T3 Code

Inside a T3 Code thread, nodes go to T3 Code's own delegated threads instead of your provider's subagents: call the `delegate_task` tool (of the `t3-code` MCP server) once per task with `dispatch.arguments` as given, all in one turn. Each child runs as a tab beside your thread, and T3 Code wakes your thread when one finishes. So after delegating, **end your turn** instead of running `msh wait`; when you wake, run `msh next --all` again. Run `msh wait` only when no child is running. If `delegate_task` refuses a task, run its `releaseCommand` right away: no child will wake you for it, and `msh wait` would keep counting it as running. Your thread sleeps until a child ends, so children put their step back instead of waiting for you (`--hand-back`). `msh next --all` then shows the question. Answer it with `msh answer` and claim again. If a child ends without recording its node, finish it as above with the done or fail command from its task prompt.

Normal claims return `tool`, `server` and `arguments` in each dispatch. The workflow driver adds `--workflow` to request the complete `selection` for its agent step. Children inherit your provider and model. `--provider <id>` (from `orchestrator_capabilities`, e.g. `codex`) runs them on another provider; for a provider instance without a known default model, also set `MSHR_T3_MODEL`. Children never get more permission than your thread, and their shells lack msh's environment, so each prompt also says how to run msh if it is not on their PATH. `msh connect t3code` installs nothing; it prints this guide. If the mshr MCP server is loaded, call `mshr_map` once so the run map shows in your thread.

**Experimental: no lead at all.** `msh connect t3code --workflow` installs a T3 Code workflow (`~/.t3/workflows/mshr.ts`, needs Settings → Labs → Workflows) that drives the graph by itself: it runs `msh wait`, claims ready agent nodes with `msh next --all --client t3code --workflow`, runs each as a T3 agent thread, and finishes any node a thread left unrecorded with its claim. A failed required node becomes a question under T3's *Needs you*. The graph state stays in `.mshr/`. It is opt-in and may change: nodes claimed together must all finish before the next ones are claimed, and the same graph must not also be driven by a lead.

## Models

Give an agent node `model: fast | default | deep` (or a model name). Connectors map it to the client:

| model | Claude Code (Agent tool) | Codex (agent type) | Antigravity (agent) | T3 Code (delegate_task) | headless `claude` / `codex` runners |
|---|---|---|---|---|---|
| fast | haiku | `mshr_step_fast` (low reasoning effort) | `mshr-step-fast` (flash) | provider's effort option low | `--model haiku` / `-c model_reasoning_effort=low` |
| default | same as you | `mshr_step` | `mshr-step` (same as you) | same as you | runner default |
| deep | opus | `mshr_step_deep` (high reasoning effort) | `mshr-step-deep` (pro) | provider's effort option high | `--model opus` / `-c model_reasoning_effort=high` |

Use `fast` for mechanical steps (renames, formatting, small docs) and `deep` for design and tricky debugging. Changing a node's model reruns it.
