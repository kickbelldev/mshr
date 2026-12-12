---
name: mshr
description: Run multi-step work (installs, builds, tests, linters, codegen, plus steps that need your judgment) as a task graph with the msh CLI. Independent steps run in parallel in the background, unchanged steps are skipped via a content-hash cache, and only steps that need judgment come back to you. Use when a task has several shell steps or a check-fix-recheck loop.
---

# mshr: run work as a task graph

`msh` executes a dependency graph for you. Shell steps (`run` nodes) are executed by msh itself, in parallel, as soon as their dependencies finish. Steps that need judgment (`agent` nodes) are handed back to you. You read short summaries, not full logs, so your context stays small.

Check it is installed with `msh --version`. If not, install it with `npm install -g @mshr/cli` (Node.js 24+).

## When to use it

Use it when:
- there are 3+ shell steps, some independent (build, typecheck, lint, test, codegen)
- you will run the same checks repeatedly while fixing things (unchanged steps are skipped)
- deterministic steps are mixed with steps that need you (review, fix, summarize)

Skip it for one or two commands. Just run them.

## 1. Write the graph

Pick nodes from what the project already defines: `package.json` scripts, `Makefile` targets, CI workflow steps (`.github/workflows/*.yml`), `pyproject.toml`/`tox.ini`, `Cargo.toml`. One node per command, edges only where one step needs another's output (tests need the build, lint usually needs nothing but install).

Create `mshr.yaml` at the project root (or pipe JSON/YAML into `msh plan -`).

```yaml
version: 1
nodes:
  install:
    run: npm ci
    # Recreate missing dependencies even when the lockfile is unchanged.
  build:
    run: npm run build
    needs: [install]
    inputs: ["src/**", tsconfig.json, package.json, package-lock.json]
    outputs: ["dist/**"]            # tests read dist/, so they rerun when it changes
  lint:
    run: npm run lint
    needs: [install]
    inputs: ["src/**", package.json, package-lock.json]
    optional: true
  test:
    run: npm test
    needs: [build]
    inputs: ["src/**", "test/**", package.json, package-lock.json]
    optional: true                  # so review still runs to summarize failures
  review:
    agent: Read the test and lint summaries and list the root causes of any failures.
    needs: [test, lint]
```

Node fields:
- `run`: shell command, executed by msh. Or `agent`: an instruction for you. Exactly one.
- `title`: a short human-readable name ("Build the parser"). `msh map` and the plugin views show it next to the id. Keep ids short and stable; titles can change without invalidating the cache.
- `needs`: ids that must succeed first. List only real dependencies; extra edges remove parallelism.
- `inputs`: file globs that affect the result. **A run node is cached only if it declares `inputs`** (use `inputs: []` when it depends only on its `needs`). Without `inputs` it always runs.
  For test and check nodes, list the source and test files they read (`inputs: ["src/**", "test/**"]`), not `[]`. With `[]` the node stays cached when someone edits those files outside the graph, and you get a stale pass.
- `outputs`: file globs the node produces (`outputs: ["dist/**"]`). Declare them on build and codegen nodes whose files later nodes read. Then a run that produces none of them fails, later nodes rerun when the files change even if the log is the same, and a cached node runs again when its files were deleted or edited. Agent nodes can declare them too (`msh done` is refused until the files exist).
- For agent nodes, list the files the instruction works from (a spec, a brief) in `inputs`. Agent nodes are cached by their instruction and upstream results, so without it an edited SPEC.md reuses the old result. Do not list the files the node writes.
- `fingerprint: exit`: downstream caching uses only the exit code. Use it for commands whose output changes every run (timings, timestamps), like most test runners. Do not use it in front of an agent node that reads the output (`msh plan` warns).
- `fixes: <node>` on a check: when the check fails, msh reruns that upstream node with the check's output as its note, up to `retries` times (default 2), then leaves the failure to you. It also stops early when the check fails exactly as on the previous try, since then the check itself is usually wrong. Use it for checks whose output tells the agent what to fix (length limits, missing headings, failing tests).
- `each` and `vars`: write one node for many similar ones. `{name}` in the text, command, `inputs`, `needs` and `fixes` is replaced; `{id}` is the node id; unknown `{...}` is left alone.
  ```yaml
  research-{tool}:
    agent: "Research {name}; write research/{tool}.md"
    each: [{ tool: clova, name: Clova Note }, { tool: otter, name: Otter.ai }]
  check-{tool}:
    run: node check.mjs {tool}
    needs: ["research-{tool}"]
    fixes: research-{tool}
    each: [{ tool: clova }, { tool: otter }]
  compare: { agent: "Compare the tools", needs: ["check-{tool}"] }   # waits for every check-*
  ```
  Inside `[ ]` and `{ }`, quote anything that contains `{name}`; YAML otherwise reads the braces as a map.
  The loaded graph holds the expanded nodes (`research-clova`, ...); `msh export` writes them out expanded.
  In `run`, each value goes in as one quoted shell word.
- `result: "<shape of the JSON>"`: the node hands structured data to later nodes. A run node writes JSON to `$MSHR_RESULT`; a headless agent is told to; an interactive one passes `msh done <id> --result '<json>'`. Later nodes see it in their prompt, run nodes in the JSON file `$MSHR_UPSTREAM`.
- `each: { from: <node>, path: items }`: expand at run time, one node per item of that node's result list (object items give `{field}`, every item gives `{item}` and `{index}`). If the list changes on a later run, msh re-expands: new items get nodes, gone items are removed, unchanged items keep their cached result. `needs: ["fix-{file}"]` waits for whatever the list turned out to be.
- `planner: true`: the node's result is `{ "ops": [...] }` (add, replace, remove, rewire, as in `msh patch`) for the graph after it. msh applies it when the node finishes. It cannot change itself or the nodes before it.
- `when: { from: <node>, path: verdict, equals: needs-work }` (or `notEquals`, `in: [...]`, or just `from`/`path` for "is set"): run only if true, otherwise the node is `skipped`. A node whose needs were all skipped is skipped too; a node with at least one need that ran still runs.
- `optional: true`: if it fails, later nodes go on anyway (e.g. an advisory lint).
- `report`: a regex that picks the lines for the summary (e.g. `report: "SMOKE|PASS|FAIL"`). Use it when the useful line is not near the end of the output.
- `cwd`, `env`, `timeout` (seconds). Set `timeout` on anything that might hang (servers, watch modes, network). `msh status` shows how long a running node has been going.

Prefer `run` nodes. Every step msh runs is a step you do not spend tokens on.

### Assigning an agent task

The lead writes the scope and completion criteria in the node's `agent` instruction. For example, “Review PR #15 for cases where dispatch changes an explicitly selected agent name. Report the input, the resulting name, and the impact.”

When a review criterion applies across tasks, give the nodes a shared `role` such as `reviewer` and record the criterion with `msh note --role reviewer "Check which package owns each policy and where it is duplicated."` With the host runner, a node with a role waits for a member who has that role (see `msh skill teams`). A headless runner can use the same role notes.

For a one-off review delegated by the lead, use `runner: host` (or inherit it), leave `team` and `role` unset, and put the review criteria in the instruction. Choose the client agent and model separately: Claude Code can run `mshr-step` with `model: deep`. msh assembles the prompt and completion command, the connector prepares the host call, and the assigned agent performs the review and records its findings.

### Splitting work

A graph that is too coarse runs one agent at a time and redoes everything when one part fails. Split agent work like this:

- **One deliverable per agent node**: one file, one module, one section, one target. If the instruction says "and" between separate results, make separate nodes.
- **A check right after each agent node**: a `run` node that tests just that deliverable (its unit tests, a format or length check), with `fixes: <agent node>` so failures go back automatically. Put the full test suite after all of them.
- **Investigate, then fan out, inside the graph**: when the parts are only known after looking (which tests fail, which pages to write, which candidates to compare), do not look yourself and type the list into the graph. Add a node that finds the list and returns it as its `result`, and expand the work from it with `each: { from: ... }`. The graph then stays right when the list changes: a rerun finds the list again, adds and removes branches, and keeps unchanged branches cached. It also keeps the finding out of your own context. Do not put "find the problems and fix them" in one node either.
- **Decide with data, not prose**: a reviewer or judge node returns a `result` like `{ "verdict": "ok" | "needs-work" }`; branch with `when`.
- **Use a planner node** when even the shape of the follow-up work depends on what was found.

`msh plan` prints hints when an agent node has no check after it, asks for several deliverables, reads a file that is not in its `inputs`, or when agent nodes can only run one at a time. Treat them as prompts, not errors.

Example: fix failing tests without knowing in advance which ones fail. `tests` runs the suite and may fail (`optional`); `triage` reads its output and returns the list; each item gets its own fix and its own check.

```yaml
nodes:
  tests:
    run: npm test
    inputs: ["src/**", "test/**"]
    optional: true                 # failing is the expected case here
                                   # no fingerprint: exit here, or triage would not rerun when the failures change
  triage:
    agent: >-
      Read the failing tests in the output above and the files they touch.
      Group them by the one source file that has to change.
    runner: cheap                  # a small model is enough to sort a list
    needs: [tests]
    result: '[{ "file": "src/x.js", "tests": "failing test names", "pattern": "regex matching exactly those test names" }]'
  fix-{file}:
    agent: "Make these tests pass by editing only {file}: {tests}"
    each: { from: triage }
  check-{file}:
    run: node --test --test-name-pattern {pattern} test/*.test.js   # only this item's tests
    needs: ["fix-{file}"]
    fixes: fix-{file}
    inputs: ["src/**", "test/**"]
    each: { from: triage }
  test-all: { run: npm test, needs: ["check-{file}"], inputs: ["src/**", "test/**"] }
```

Try one check command by hand before `msh run`: a broken check fails every item and wastes agent runs. Each check must test only its own item. The fixes run at the same time, so a full-suite check fails on the other items' unfinished work and sends its fix back for nothing. Have the list node return whatever the check needs to select the item (a test-name pattern, a file, a URL). Values are passed to `run` as single shell words, so `{pattern}` needs no quotes.

When the list comes from a command (files matching a pattern, items in a JSON file), make `triage` a `run` node that writes JSON to `"$MSHR_RESULT"` instead of an agent node.

Use a stable unique ASCII key for each dynamic item. Different paths or non-Latin names can produce the same normalized id. A collision stops expansion and names the conflicting positions. Use `{index}` if ordering is stable.

## 2. Run and wait

Use `msh plan --strict` to reject unknown node fields. For unattended checks, `msh run --foreground --strict --json` exits with 0 on completion, 1 on failure, or 3 for unfinished work such as an agent waiting for a claim. Use `msh show <id> --log` to read full command output if a summary was shortened.

```sh
msh plan            # validate and load mshr.yaml
msh run             # start; returns immediately
msh wait            # blocks until you are needed (default timeout 60s)
```

`msh wait` prints why it returned, then a one-line-per-node status:

| First line | What to do |
|---|---|
| `agent node ready` | `msh next`, do the work, then the `msh done <id> --claim <token> ...` command it printed |
| `a node failed` | `msh show <id>` (summary) or `msh show <id> --log` (full output), fix, then edit the graph or `msh rerun <id>` |
| `still running (timeout)` | call `msh wait` again |
| `all nodes finished` | done; report to the user |
| `the budget is used up` | new agent runs are on hold; `msh budget --usd n` to continue, or stop and tell the user what was spent |
| `nothing is running and nothing can start` | something failed earlier or an agent node is still claimed; check `msh status` |

Keep calling `msh wait` until it says `all nodes finished`. Use `--timeout <sec>` to fit your shell tool's limit.

## 3. Handle agent nodes

```sh
msh next                               # claims one ready agent node, prints instruction, upstream summaries and its claim token
msh done review --claim <token> --summary "2 failures, both from the null check in parse.ts"
msh fail review --claim <token> --reason "cannot reproduce"   # if you cannot complete it
```

`msh next` prints the exact `msh done` / `msh fail` command with the token; copy it. The token is your assignment: if the node is released, re-planned or taken over meanwhile, your late `msh done` is refused and nothing is recorded. `msh task <id>` shows it again (members add `--as <name>`); the token appears only for whoever holds the assignment. To finish a node you do not hold (a failed node you fixed by hand, or one stuck with someone else), the lead uses `--takeover --plan <id>` with the plan ID from the task they reviewed. Never substitute a new ID for stale work. Taking over ends the holder's assignment and does not apply their worktree.

Downstream nodes start as soon as you call `msh done`. Other run nodes keep running while you work. You may hand an agent node to a subagent.

Your `--summary` becomes the node's output: downstream agent nodes see it, and if upstream results are unchanged next time, the node is skipped with the same summary.

## 4. Fix and re-run

After you change code, just re-run. Only nodes whose inputs or upstream outputs changed actually execute:

```sh
msh run && msh wait
```

This also works while a run is still going: nodes that are running finish, then run again against the current files; everything else is re-evaluated right away.

To change the graph itself, edit it in place instead of rewriting the file. Each edit is validated (no cycles, no dangling deps) and applied atomically; only the changed nodes and their descendants re-run. If a run is in progress, the edit takes effect immediately.

```sh
msh add fix --agent "Fix the failing parser test" --needs test
msh add build --replace --run "npm run build -- --strict" --needs install --inputs "src/**"
msh dep review --needs fix,lint
msh rm lint
msh rerun test                 # run again ignoring the cache (e.g. flaky test)
msh patch ops.json             # several ops at once: add, replace, rewire, remove, rerun
```

`ops.json` example: `[{"op":"add","id":"fix","node":{"agent":"...","needs":["test"]}},{"op":"rewire","id":"review","needs":["fix"]}]`

## 4b. Parallel agent nodes (runners)

Agent nodes normally come back to you one at a time. Give them a `runner` and msh starts a headless agent for each, in parallel, while you wait:

```yaml
version: 1
runner: claude                 # default for agent nodes; omit to keep them for yourself
runners:                       # optional: override presets or define your own
  claude: 'claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"'
  cheap: { command: 'claude -p --model claude-haiku-5-5 --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"', max: 4 }
nodes:
  impl-parser: { agent: "Implement src/parser.js per SPEC.md section 2. Touch only src/parser.js." }
  test-parser: { run: "node --test test/parser.test.js", needs: [impl-parser], inputs: ["src/parser.js", "test/parser.test.js"] }
  impl-docs:   { agent: "Write docs/usage.md from SPEC.md.", runner: cheap }
  review:      { agent: "Review the combined result.", runner: host, needs: [test-parser, impl-docs] }
```

- Presets: `claude` (`claude -p --output-format json --permission-mode acceptEdits`, file edits only, no shell) and `codex` (`codex exec --full-auto`). `runner: host` keeps a node for you.
- The runner gets a prompt with the instruction and its upstream summaries (stdin and `$MSHR_PROMPT_FILE`). Its last lines become the summary. A line starting `FAILED:` or a non-zero exit fails the node.
- `max` caps concurrent nodes per runner (default 3).
- `budget: { usd: 5, agentRuns: 30 }` at the top of the graph caps what headless agent runs may spend since `msh plan` (retries and automatic send-backs count; cached nodes do not). When it is reached, runs already going finish, no new agent run starts, and `msh wait` returns `the budget is used up`. Then decide: `msh budget --usd 10` (or `--runs n`) to go on, or stop and report. `msh budget` shows what was spent. Set one whenever agents run unattended. `usd` needs a runner that reports cost (the `claude` preset does); otherwise use `agentRuns`.

How to split work for runners:
- One agent node per independent piece of work, each owning **disjoint files** (they share the working directory). Say which files it may touch.
- Follow each agent node with its own `run` check (tests, typecheck) so failures are caught per piece and only that piece is redone.
- Put integration work (wiring modules together, final review) in a later node that `needs` the checks.
- Use a cheaper model for simple nodes: give the node `model: fast` (or `deep` for hard ones, or a model name). The `claude` and `codex` presets pass it on (`fast` is haiku or low reasoning effort, `deep` is opus or high); your own runners get `$MSHR_MODEL_TIER` and `$MSHR_MODEL`. Changing a node's model reruns it. The map shows each agent node's runner and model.

Inside Claude Code, Codex, Antigravity or T3 Code you can also keep agent nodes for yourself and hand them to **your own subagents**, so they run in parallel where a person can watch them: `msh next --all --client claude-code|codex|antigravity|t3code --limit <free slots> --json`. Read `references/clients.md` (or `msh skill clients`) first.

When a check after an agent node fails, retry the agent node with feedback. The check re-runs automatically:

```sh
msh show test-parser            # see what failed
msh rerun impl-parser --note "test-parser failed: quoted fields with commas are split. Expected ..."
msh wait
```

Several nodes can take the same note at once: `msh rerun research-a research-b --note "..."`.

Put format checks (required headings, word or character limits, number of sources) in `run` nodes after agent nodes, also for writing and research work. An agent can report success while the file is in the wrong place or too long; the check catches it.

If the node is already running (for example because an upstream node changed), `msh rerun --note` stops that run and starts one with your note, so you do not pay for a run whose result would be thrown away.

## 4c. Teams of interactive members (larger work)

For large work you can act as a **lead** of an organization: **teams** own a feature end to end and its files (`owns`), **roles** are disciplines like frontend/backend, and **members** are long-lived interactive agent sessions in a terminal app (tmux by default) that take their team's nodes with `msh work`. `msh wait` then also wakes you for team signals (no member for ready work, one team overloaded while another idles, a node touching another team's files, a stuck question, a member waiting for a person).

Use it only when several people-sized pieces of work run for a long time at once. Before using it, read the full guide: `references/teams.md` next to this file, or `msh skill teams`.

## 5. Inspect

```sh
msh status              # one line per node; shows tries and agent cost when a node ran more than once
msh show <id>           # summary: exit code, error-looking lines for failures, last lines
msh show <id> --log     # full output; only when the summary is not enough
msh why <id>            # why it ran or used the cache, and whether the next msh run will rerun it
msh graph               # Mermaid flowchart
msh map --open          # one HTML page for a person: graph, timeline of every attempt, summaries, costs
```

Add `--json` to any command for machine-readable output. When the user wants to see what happened in a run, give them `msh map` (it writes `.mshr/map.html`) rather than pasting status output.

## Notes

- State lives in `.mshr/` at the project root. Add it to `.gitignore`.
- `msh gc` prunes cache entries no node uses (older than `--days`, default 7), run files of removed nodes and earlier claims, and orphaned `refs/mshr/clean`/`refs/mshr/plans` git refs. Run `msh gc --dry-run` first to see the list. It keeps `refs/mshr/kept/*` (unapplied work saved from member or runner worktrees) and only counts them; pass `--kept` only after checking them with `git for-each-ref refs/mshr/kept`, or when the user says to drop them.
- `msh plan` replaces the whole graph and is refused while a run is in progress; use the edit commands then. Planning a graph from a different file than the current one is refused unless you pass `--replace`.
- Several graphs side by side (e.g. the project's build graph plus a graph for one task): `msh plan graphs/task.yaml -g task`, then `msh -g task <command>` or `export MSHR_GRAPH=task`. Each named graph has its own state, cache and members.
- `msh -C <dir> <command>` targets the project at `<dir>`, ignoring inherited `MSHR_ROOT`/`MSHR_GRAPH` from the environment.
- `msh <command> --help` shows just that command's usage.
- Edit commands change the loaded graph, not your YAML file. `msh export <file>` writes the current graph back when you want to keep the edits.
- `msh wait` reports a failure once; the same node failing again with the same output does not wake it again (it still shows in `msh status`).
- One lead per checkout. Two leads running `msh` on the same directory share one state and fight over it. Give each lead its own git worktree, or its own named graph (`-g`).
- A failed node blocks only its descendants. Independent branches keep running.
