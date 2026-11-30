---
name: mshr
description: Run multi-step work (installs, builds, tests, linters, codegen, plus steps that need your judgment) as a task graph with the msh CLI. Independent steps run in parallel in the background, unchanged steps are skipped via a content-hash cache, and only steps that need judgment come back to you. Use when a task has several shell steps or a check-fix-recheck loop.
---

# mshr: run work as a task graph

`msh` executes a dependency graph for you. Shell steps (`run` nodes) are executed by msh itself, in parallel, as soon as their dependencies finish. Steps that need judgment (`agent` nodes) are handed back to you. You read short summaries, not full logs, so your context stays small.

Check it is installed with `msh --version`. If not, install it with `npm install -g @mshr/cli` (Node.js 20+).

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
    inputs: [package.json, package-lock.json]
  build:
    run: npm run build
    needs: [install]
    inputs: ["src/**", tsconfig.json]
  lint:
    run: npm run lint
    needs: [install]
    inputs: ["src/**"]
  test:
    run: npm test
    needs: [build]
    inputs: ["src/**", "test/**"]
    fingerprint: exit
  review:
    agent: Read the test and lint summaries and list the root causes of any failures.
    needs: [test, lint]
```

Node fields:
- `run`: shell command, executed by msh. Or `agent`: an instruction for you. Exactly one.
- `needs`: ids that must succeed first. List only real dependencies; extra edges remove parallelism.
- `inputs`: file globs that affect the result. **A run node is cached only if it declares `inputs`** (use `inputs: []` when it depends only on its `needs`). Without `inputs` it always runs.
  For test and check nodes, list the source and test files they read (`inputs: ["src/**", "test/**"]`), not `[]`. With `[]` the node stays cached when someone edits those files outside the graph, and you get a stale pass.
- `fingerprint: exit`: downstream caching uses only the exit code. Use it for commands whose output changes every run (timings, timestamps), like most test runners.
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

### Splitting work

A graph that is too coarse runs one agent at a time and redoes everything when one part fails. Split agent work like this:

- **One deliverable per agent node**: one file, one module, one section, one target. If the instruction says "and" between separate results, make separate nodes.
- **A check right after each agent node**: a `run` node that tests just that deliverable (its unit tests, a format or length check), with `fixes: <agent node>` so failures go back automatically. Put the full test suite after all of them.
- **Investigate, then fan out, inside the graph**: when the parts are only known after looking (which tests fail, which pages to write, which candidates to compare), do not look yourself and type the list into the graph. Add a node that finds the list and returns it as its `result`, and expand the work from it with `each: { from: ... }`. The graph then stays right when the list changes: a rerun finds the list again, adds and removes branches, and keeps unchanged branches cached. It also keeps the finding out of your own context. Do not put "find the problems and fix them" in one node either.
- **Decide with data, not prose**: a reviewer or judge node returns a `result` like `{ "verdict": "ok" | "needs-work" }`; branch with `when`.
- **Use a planner node** when even the shape of the follow-up work depends on what was found.

`msh plan` prints splitting hints when an agent node has no check after it, asks for several deliverables, or when agent nodes can only run one at a time. Treat them as a prompt to split, not as errors.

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

## 2. Run and wait

```sh
msh plan            # validate and load mshr.yaml
msh run             # start; returns immediately
msh wait            # blocks until you are needed (default timeout 60s)
```

`msh wait` prints why it returned, then a one-line-per-node status:

| First line | What to do |
|---|---|
| `agent node ready` | `msh next`, do the work, `msh done <id> --summary "..."` |
| `a node failed` | `msh show <id>` (summary) or `msh show <id> --log` (full output), fix, then edit the graph or `msh rerun <id>` |
| `still running (timeout)` | call `msh wait` again |
| `all nodes finished` | done; report to the user |
| `nothing is running and nothing can start` | something failed earlier or an agent node is still claimed; check `msh status` |

Keep calling `msh wait` until it says `all nodes finished`. Use `--timeout <sec>` to fit your shell tool's limit.

## 3. Handle agent nodes

```sh
msh next                               # claims one ready agent node, prints instruction + upstream summaries
msh done review --summary "2 failures, both from the null check in parse.ts"
msh fail review --reason "cannot reproduce"   # if you cannot complete it
```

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

- Presets: `claude` (`claude -p --permission-mode acceptEdits`, file edits only, no shell) and `codex` (`codex exec --full-auto`). `runner: host` keeps a node for you.
- The runner gets a prompt with the instruction and its upstream summaries (stdin and `$MSHR_PROMPT_FILE`). Its last lines become the summary. A line starting `FAILED:` or a non-zero exit fails the node.
- `max` caps concurrent nodes per runner (default 3).

How to split work for runners:
- One agent node per independent piece of work, each owning **disjoint files** (they share the working directory). Say which files it may touch.
- Follow each agent node with its own `run` check (tests, typecheck) so failures are caught per piece and only that piece is redone.
- Put integration work (wiring modules together, final review) in a later node that `needs` the checks.
- Use a cheaper model for simple nodes.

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

For bigger work you can run an organization: you are the **lead**; **teams** own a feature end to end (vertical); **roles** are disciplines like frontend/backend (horizontal); **members** are long-lived interactive agent sessions in a terminal app (`--term tmux` by default; also `cmux`, `herdr`, `orca`; with cmux, run msh and yourself from a cmux terminal, since cmux only accepts control from processes inside it by default), each in one team with one or more roles. A human can watch and step into any member.

Decide the shape from the size of the work:
- small: no teams; do agent nodes yourself or use headless runners
- large: a few teams, each owning disjoint files, 1-2 members each

```yaml
teams:
  data: { owns: ["src/csv.js", "src/lru.js"] }
  text: { owns: ["src/template.js"] }
org: { maxMembers: 4, maxPerTeam: 2 }
nodes:
  impl-csv: { agent: "Implement src/csv.js per SPEC.md", team: data, role: dev }
  test-csv: { run: "node --test test/csv.test.js", needs: [impl-csv], inputs: ["src/csv.js", "test/csv.test.js"] }
```

```sh
msh plan && msh run
msh members up --team data --role dev -n 1 --agent '<interactive agent command>'   # prompt is in $MSHR_BOOT_FILE
msh org                      # teams, members, workload, signals
msh wait                     # also returns when the org needs your decision
```

Cross-team work:
- A node with `role` but no `team` goes to any member with that role (work that spans teams).
- `review: <role>` on a node adds `<id>-review`, done by a member with that role from **another** team. A failed review means: send the work back (`msh rerun <id> --note "<review findings>"`).
- `msh note --role <r> "convention"` shares a decision with every member of that role; it is attached to their tasks.
- Members can `msh ask --role <r> "question" --as <name> --wait`; a member with that role in another team answers, and the answer goes into the role notes.
- For long or multi-line text (an interface description, a question, a summary), write it to a file and pass `--file <path>` to `note`, `ask`, `done` or `fail`. Shell arguments containing `>`, quotes or newlines make the member's agent stop for a permission prompt.

Members loop on `msh work --as <name>` by themselves; msh types a reminder into idle members when work for them is ready. A node with `team` (and optional `role`) goes only to a member of that team with that role. Agent nodes without a team are yours (`msh next`).

When `msh wait` says the team setup needs a decision, read the signals and act:
- team has ready nodes but no suitable member: `msh members up --team <t> --role <r>` or `msh assign <node> --team <other>`
- one team has a queue while members elsewhere are idle: `msh move <member> --team <t>` (applied after its current node) or `msh assign`
- a node changed files owned by another team: review it, or reassign follow-up work to the owner
- a member needs a person (folder trust dialog, permission prompt): tell the user which member and what it asks; you cannot answer it for them
- a question (`ask-N`) is stuck: either everyone who could answer is busy (after a minute), or they are all waiting for answers to their own questions (a deadlock, reported at once). Answer it yourself: `msh next ask-N`, then `msh done ask-N --summary "<answer>"` (or `--file`); answering one question of a deadlock usually frees the rest
- `msh team add <name> --owns <glob>` / `msh team rm <name>` to reshape teams (a team with live members cannot be removed); `msh team merge <a> --into <b>` when two teams keep touching each other's files or waiting on each other: owns, nodes and members move to `b`, and work in progress keeps going; `msh assign <node> --lead` to take a node back

Before the first `msh members up` in a folder, tell the user: a new agent session usually asks them to trust the folder once per member, and they need to answer it (the hint `msh members up` prints says where to look).

Isolation: by default members share the project folder. With `org: { isolation: worktree }` (or `isolation: worktree` on one team) each member, and each headless agent node, works in its own git worktree outside the project; its changes reach the project folder only when the task finishes (`msh done`), all at once. If they conflict with what changed meanwhile, the node fails with the conflicting files and you decide (usually `msh rerun <id>`, which starts again from the current tree). `org.share` lists paths linked into each worktree (default `node_modules`).

`msh wait` keeps waiting while members are working on claimed nodes, so you do not need your own polling loop. Start enough members up front for the parallel work you planned (a member started later only helps with nodes nobody has claimed yet).

`msh org` also lists members with nothing left in their team; it does not wake `msh wait` (waiting members cost almost nothing). Move them with `msh move` if another team has more parallel work than members, and stop them all with `msh members down` at the end.

Guardrails: member limits (`org.maxMembers`, default 8; `org.maxPerTeam`, default 4) and non-overlapping `owns` are enforced. Stop members with `msh members down` when done.

## 5. Inspect

```sh
msh status              # one line per node; shows tries and agent cost when a node ran more than once
msh show <id>           # summary: exit code, error-looking lines for failures, last lines
msh show <id> --log     # full output; only when the summary is not enough
msh graph               # Mermaid flowchart
```

Add `--json` to any command for machine-readable output.

## Notes

- State lives in `.mshr/` at the project root. Add it to `.gitignore`.
- `msh plan` replaces the whole graph and is refused while a run is in progress; use the edit commands then. Planning a graph from a different file than the current one is refused unless you pass `--replace`.
- Several graphs side by side (e.g. the project's build graph plus a graph for one task): `msh plan graphs/task.yaml -g task`, then `msh -g task <command>` or `export MSHR_GRAPH=task`. Each named graph has its own state, cache and members.
- `msh <command> --help` shows just that command's usage.
- Edit commands change the loaded graph, not your YAML file. `msh export <file>` writes the current graph back when you want to keep the edits.
- `msh wait` reports a failure once; the same node failing again with the same output does not wake it again (it still shows in `msh status`).
- One lead per checkout. Two leads running `msh` on the same directory share one state and fight over it. Give each lead its own git worktree, or its own named graph (`-g`).
- A failed node blocks only its descendants. Independent branches keep running.
