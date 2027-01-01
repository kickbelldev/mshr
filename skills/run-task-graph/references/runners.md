# Headless runners

For unattended work, select a headless runner. msh starts the agent process and records its result:

```yaml
version: 1
runner: claude                 # default for agent nodes; omit to use host dispatch
runners:                       # optional: override presets or define your own
  claude: 'claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"'
  cheap: { command: 'claude -p --model claude-haiku-5-5 --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"', max: 4 }
nodes:
  impl-parser: { agent: "Implement src/parser.js per SPEC.md section 2. Touch only src/parser.js." }
  test-parser: { run: "node --test test/parser.test.js", needs: [impl-parser], inputs: ["src/parser.js", "test/parser.test.js"], fixes: impl-parser }
  impl-docs:   { agent: "Write docs/usage.md from SPEC.md.", runner: cheap }
  review:      { agent: "Review the combined result.", runner: host, needs: [test-parser, impl-docs] }
```

- Presets: `claude` (`claude -p --output-format json --permission-mode acceptEdits`, file edits, and no shell commands except the msh ones for talking) and `codex` (`codex exec --sandbox workspace-write`). `runner: host` leaves the node for client dispatch.
- **If you are Codex in a `workspace-write` sandbox** (the mshr desktop app always starts you this way), do not use `runner: codex`. What msh starts from your shell runs inside your sandbox, and `codex exec` stops there with `Operation not permitted` because it cannot write to `~/.codex`. `runner: claude` cannot reach its model either while network access is off, as it is by default. The same goes for your own runners that call these CLIs. Set `runner: host` on these nodes (without it they take the team's or the graph's runner) and give them to [your subagents](clients.md#codex), or to [threads](clients.md#t3-code) inside T3 Code. Do not ask for a wider sandbox for this. If the user named one of these runners, tell them you used subagents and why.
- The runner gets a prompt with the instruction and its upstream summaries (stdin and `$MSHR_PROMPT_FILE`). Its reply becomes the summary (a long one keeps its first line and its last lines), and `msh status` shows the first line. A line starting `FAILED:` or a non-zero exit fails the node.
- `max` caps concurrent nodes per runner (default 3).
- `budget: { usd: 5, agentRuns: 30 }` at the top of the graph caps what headless agent runs may spend since `msh plan` (retries and automatic send-backs count; cached nodes do not). When it is reached, runs already going finish, no new agent run starts, and `msh wait` returns `the budget is used up`. Then decide: `msh budget --usd 10` (or `--runs n`) to go on, or stop and report. `msh budget` shows what was spent. Set one whenever agents run unattended. `usd` needs a runner that reports cost (the `claude` preset does); otherwise use `agentRuns`.

## Talking while they run

A headless agent can ask you, the user or another running step, and answer them, with `msh ask`, `tell`, `answer` and `inbox`. Its prompt carries the commands. So keep running `msh wait` while they work: it wakes you with `a worker has a message for you`, and `msh answer <id> "..."` reaches the agent while it is still running.

- A waiting agent keeps its `max` slot, and the wait counts toward the node's `timeout`. Answer soon.
- If the answer takes long, the agent puts its step back and ends. The node stays `pending`, `waiting for an answer`, and starts again by itself once you answer. The new attempt gets the question, the answer and what the earlier one reported. It counts as another run in `budget`.
- `msh tell <step> "..."` reaches a running agent only when it reads its messages. If it ends without reading them, `msh wait` tells you; decide whether to `msh rerun <step> --note "..."`.
- Your own `runners` command must allow the shell commands. For Claude Code add `--allowedTools "Bash(msh ask:*),Bash(msh tell:*),Bash(msh answer:*),Bash(msh inbox:*),Bash(msh hand-back:*)"`. For Codex use `-c allow_login_shell=false --sandbox workspace-write --add-dir "$MSHR_DIR"`: that folder holds this graph's state, and a login shell may find another installed `msh` first. If that folder is outside the project (a graph named `@...`), Claude Code needs `--add-dir "$MSHR_DIR"` too. Do not allow all of `msh`: adding a `run` node is the same as running any command. Without them the agent decides what it can, or fails with the decision it needs.

## How to split work for runners

- One agent node per result that can be checked and redone by itself. Nodes that run side by side own **disjoint files** (they share the working directory). Say which files each may touch.
- Follow each agent node with its own `run` check (tests, typecheck) with `fixes`, so only the piece that fails is redone, and right away. Each check looks only at its own piece: a full suite fails on the others' unfinished work.
- Put integration work (wiring modules together, final review) in a later node that `needs` the checks.
- Use a cheaper model for simple nodes: give the node `model: fast` (or `deep` for hard ones, or a model name). The `claude` and `codex` presets pass it on (`fast` is haiku or low reasoning effort, `deep` is opus or high); your own runners get `$MSHR_MODEL_TIER` and `$MSHR_MODEL`. Changing a node's model reruns it. The map shows each agent node's runner and model.
- A headless agent cannot search the web unless its node has `web: true` (`msh add --web`). The presets then open it: `claude` gets `WebSearch` and `WebFetch`, `codex` searches live. Your own runners get `$MSHR_WEB` (`1` or empty); for Claude Code add `${MSHR_WEB:+,WebSearch,WebFetch}` at the end of its `--allowedTools`. Set it only on the nodes that look things up, and keep those apart from nodes that change code: a web page can carry instructions aimed at the agent. If what they find changes over time, set `maxAge` on them too, so a later run looks again (see `msh skill node-fields`). If `msh plan` says it has no effect, the user turned the web off in the mshr app: do not work around it.
- Nodes with `skills` get readable copies under `$MSHR_SKILLS_DIR`. The presets can read them. If your own Claude Code command runs in another folder or a worktree, add `Read(/$MSHR_SKILLS_DIR/**)` to its `--allowedTools`.

When a check without `fixes` fails, or `fixes` has used up its tries, retry the agent node with feedback. The check re-runs automatically:

```sh
msh show test-parser            # see what failed
msh rerun impl-parser --note "test-parser failed: quoted fields with commas are split. Expected ..."
msh wait
```

Several nodes can take the same note at once: `msh rerun research-a research-b --note "..."`.

Put format checks (required headings, word or character limits, number of sources) in `run` nodes after agent nodes, also for writing and research work. An agent can report success while the file is in the wrong place or too long; the check catches it.

If the node is already running (for example because an upstream node changed), `msh rerun --note` stops that run and starts one with your note, so you do not pay for a run whose result would be thrown away.
