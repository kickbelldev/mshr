# @mshr/cli

The `msh` command of [mshr](https://github.com/kickbelldev/mshr), a task graph runtime for AI agents such as Claude Code, Codex and Cursor. ([한국어](https://github.com/kickbelldev/mshr/blob/main/README.ko.md))

msh follows the graph and runs commands such as tests and builds itself, in parallel where it can. It hands only the steps that need judgment to the agent. Steps whose inputs did not change reuse their last result, and the agent reads short summaries instead of full logs.

## Install

You need Node.js 24 or later.

```sh
npm install -g @mshr/cli
msh --version
```

## Teach your agent to use it

`msh setup` finds Claude Code, Codex (with ChatGPT desktop) and Antigravity on your computer and installs the mshr plugin in each. Run it again to update the plugins. `msh setup --dry-run` shows the commands without running them.

To do it by hand, or for another agent:

- **Claude Code**: `/plugin marketplace add kickbelldev/mshr`, then `/plugin install mshr@mshr`. Or copy the skills into your project: `mkdir -p .claude/skills && cp -R "$(dirname "$(msh skill --path)")" "$(dirname "$(msh skill inspect --path)")" .claude/skills/`.
- **Codex and ChatGPT desktop**: `codex plugin marketplace add kickbelldev/mshr`, then `codex plugin add mshr@mshr` ([plugin docs](https://github.com/kickbelldev/mshr/blob/main/docs/plugins.md)).
- **Antigravity**: `agy plugin install https://github.com/kickbelldev/mshr/tree/main/plugin-antigravity`.
- **Cursor and other agents**: add the instructions to the agent's rules file, for example `msh skill >> AGENTS.md`, or point the agent to the file that `msh skill --path` prints.

`msh skill` covers planning and handing out a new graph. `msh skill inspect` covers taking over a graph, diagnosing it, and checking what a rerun would affect.

## Try it

```yaml
# mshr.yaml (for an npm project with a package-lock.json and lint and test scripts)
version: 1
nodes:
  install: { run: npm ci, inputs: [package.json, package-lock.json] }
  lint:    { run: npm run lint, needs: [install], inputs: ["src/**"], optional: true }
  test:    { run: npm test, needs: [install], inputs: ["src/**", "test/**"], optional: true }
  review:  { agent: "Read the test and lint summaries and list the root causes of any failures.", needs: [test, lint] }
```

```sh
msh plan            # check the graph and load it
msh run             # start in the background
msh wait            # returns when the agent has something to do
msh next            # take an agent node
msh done review --claim <token> --summary "..."   # the command msh next printed
msh map --serve --open   # live run map where you answer the agent's questions and approval requests
```

There is also a [first example](https://github.com/kickbelldev/mshr/tree/main/examples/quickstart) you can run right after installing. The [graph file reference](https://github.com/kickbelldev/mshr/blob/main/docs/graph-file.md) lists every field, and `msh --help` lists every command.

MIT license.
