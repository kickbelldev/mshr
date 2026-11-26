---
name: mshr
description: Run multi-step work (installs, builds, tests, linters, codegen, plus steps that need your judgment) as a task graph with the msh CLI. Independent steps run in parallel in the background, unchanged steps are skipped via a content-hash cache, and only steps that need judgment come back to you. Use when a task has several shell steps or a check-fix-recheck loop.
---

# mshr: run work as a task graph

`msh` executes a dependency graph for you. Shell steps (`run` nodes) are executed by msh itself, in parallel, as soon as their dependencies finish. Steps that need judgment (`agent` nodes) are handed back to you. You read short summaries, not full logs, so your context stays small.

Check it is installed with `msh --version`. If not, see the project README.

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
- `fingerprint: exit`: downstream caching uses only the exit code. Use it for commands whose output changes every run (timings, timestamps), like most test runners.
- `cwd`, `env`, `timeout` (seconds). Set `timeout` on anything that might hang (servers, watch modes, network). `msh status` shows how long a running node has been going.

Prefer `run` nodes. Every step msh runs is a step you do not spend tokens on.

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

## 5. Inspect

```sh
msh status              # one line per node
msh show <id>           # summary: exit code, error-looking lines for failures, last lines
msh show <id> --log     # full output; only when the summary is not enough
msh graph               # Mermaid flowchart
```

Add `--json` to any command for machine-readable output.

## Notes

- State lives in `.mshr/` at the project root. Add it to `.gitignore`.
- `msh plan` replaces the whole graph and is refused while a run is in progress; use the edit commands then.
- A failed node blocks only its descendants. Independent branches keep running.
