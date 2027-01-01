# mshr documentation

English · [한국어](README.ko.md)

## Using mshr

| Document | What it covers |
| --- | --- |
| [README](../README.md) | What mshr is, installing it, a first example, useful commands |
| [Graph file](graph-file.md) | Every node and graph field in `mshr.yaml`, strict checking and CI exit codes |
| [Examples](../examples/README.md) | Graphs you can run right away |
| [Plugins](plugins.md) | What gets installed in Claude Code, Codex/ChatGPT and Antigravity, and where the run map appears |
| [How it works](how-it-works.md) | Execution, node states, the cache, assignments, stored state and packages |

## Agent skills

These are the instructions an agent reads. The command in parentheses prints each one.

- [Running a graph](../skills/run-task-graph/SKILL.md): writing and running an mshr graph (`msh skill`)
- [Inspecting an existing graph](../skills/inspect-task-graph/SKILL.md): the state of a graph you took over, what is blocking it, and what a rerun or an edit would affect (`msh skill inspect`)
- [Working with subagents](../skills/run-task-graph/references/clients.md): Claude Code, Codex and other clients (`msh skill clients`)
- [Running teams](../skills/run-task-graph/references/teams.md): teams, roles and interactive member sessions (`msh skill teams`)

## Maintainer documents (in Korean)

- [design.md](design.md): the full design, with every invariant and the module that owns each piece of state. [How it works](how-it-works.md) is the short English version
- [releasing.md](releasing.md): versioning, checking and publishing the `@mshr/*` packages
- [brand.md](brand.md): how to write the name, the tagline, logo files, colors and fonts
- [AGENTS.md](../AGENTS.md): repository rules, module boundaries, building and testing
- [dogfood-efficiency.md](dogfood-efficiency.md) (in Korean): time, cost and accuracy of giving work to one agent compared with using mshr, measured with [bench/](../bench/README.md)
- `dogfood-*.md`, [cmux-handoff.md](cmux-handoff.md) (in English) and [runs/](runs/README.md): notes and event logs from building mshr with mshr
- `cmux-probe/`, `herdr-probe/`, `orca-probe/`, `t3code-probe/`: captured help text and output of the terminal tools, which the adapters and their tests are based on
