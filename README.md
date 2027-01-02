<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
    <img src="assets/brand/logo-light.svg" alt="mshr" height="64">
  </picture>
</p>

<p align="center"><b>The agent drives. The graph pulls.</b></p>

<p align="center">English · <a href="README.ko.md">한국어</a></p>

mshr is a task graph runtime for multi-step work you hand to AI agents such as Claude Code and Codex. The agent writes down the steps and their order in one file. The `msh` command runs them, in parallel where it can, and shows you how far along they are.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/run-map-dark.png">
    <img src="docs/images/run-map-light.png" alt="The run map: a task graph, with a question and an approval waiting for the user" width="920">
  </picture>
</p>

## How it works

1. You ask your agent for something, as you normally would. It splits the work into steps and writes a graph file, `mshr.yaml`.
2. msh runs the graph in order. It runs commands such as tests and builds itself, and hands steps that need judgment, such as investigating, editing and reviewing, to an agent.
3. You follow progress on the run map, and answer questions and approval requests there.

The run map opens inside your agent's app or in a browser. There is also a [desktop app](#desktop-app-preview) in preview.

What you get:

- **No idle waiting.** Steps that don't depend on each other run side by side, and the next step starts as soon as the ones it needs are done.
- **No repeated work.** Only steps affected by a changed file run again. The rest reuse their last result.
- **Failures go back to whoever can fix them.** When a test fails, its output goes back to the agent that changed the code.
- **An agent for each step.** Have Claude Code implement and Codex review, or use a lighter model just for the easy steps.
- **One set of skills for every agent.** Keep each skill once in `.agents/skills`, where Codex reads it and Claude Code follows a link to it. `msh skills gather` brings scattered copies together after showing you what it would do, and each step gets only the skills it needs, including ones from your plugins.
- **Plans that change along the way.** Add steps based on what an investigation finds, or edit the graph while it runs.

mshr fits work where steps depend on each other, several agents share the job, or you go back and forth between fixing and checking. For a quick task or a single command, just run it directly.

> Status: 0.x. The graph file format and the commands may change before 1.0.

## Install

You need Node.js 24 or later (check with `node --version`). Automated tests run on Linux, and on a Mac before each release; Windows is untested. msh has no account or API key of its own. The agent you already use does the agent steps, and they count toward your usage there.

The plugins include both msh and the instructions that teach the agent to use it.

**Every app at once**: install msh from npm and run `msh setup`. It finds Claude Code, Codex (with ChatGPT desktop) and Antigravity on your computer and installs the plugin in each. Run it again to update the plugins, or add `--dry-run` to see the commands first.

```sh
npm install -g @mshr/cli     # or pnpm add -g @mshr/cli
msh setup
```

Or pick the one that matches your app. These don't need the npm install.

**Claude Code**: type these in the chat.

```
/plugin marketplace add kickbelldev/mshr
/plugin install mshr@mshr
```

**Codex and ChatGPT desktop**: run these in a terminal.

```sh
codex plugin marketplace add kickbelldev/mshr
codex plugin add mshr@mshr
```

**Antigravity**: run this in a terminal.

```sh
agy plugin install https://github.com/kickbelldev/mshr/tree/main/plugin-antigravity
```

**In a terminal, or with another agent such as Cursor**: install from npm.

```sh
npm install -g @mshr/cli
msh --version
```

To try it once without installing, run `npx @mshr/cli --help`.

To teach another agent how to use mshr, add the instructions to its rules file from your project, for example `msh skill >> AGENTS.md`. The [plugin docs](docs/plugins.md) cover each app in detail. For T3 Code, see `msh connect t3code`.

Once it is installed, open a new conversation and ask as usual. The agent writes the graph and runs it.

> Fix the login error. Use mshr to split it into finding the cause, fixing it, testing and review.

## Try it

[examples/quickstart](examples/quickstart) is a tiny shopping cart with one bug. Its graph is already written: fix the code, run a syntax check and the tests, then ask for approval.

```sh
git clone https://github.com/kickbelldev/mshr   # skip this if you already have it
cp -R mshr/examples/quickstart msh-quickstart
cd msh-quickstart
```

**With an agent**: open Claude Code or Codex in this folder and say "Run mshr.yaml with mshr". The agent fixes the code and, once the checks pass, asks for your approval.

**By hand in a terminal**: play the agent yourself to see what happens underneath. This uses the `msh` you installed from npm.

```sh
msh plan     # check mshr.yaml and load it
msh run      # start in the background and return right away
msh wait     # wait until there is something for you to do
msh next     # take "Fix the cart total"; it also prints the command to finish with
```

In `src/cart.mjs`, change `item.price` to `item.price * item.count`. Then run the `msh done fix --claim …` command that `msh next` printed, with a short summary of what you did. If you finish without fixing the code, the test fails and `fix` comes back to you.

```sh
msh wait                 # the syntax check and tests run, then it waits for approval
msh map --serve --open   # see the graph in your browser and press Approve; Ctrl-C closes it
msh wait                 # all nodes finished
msh run && msh wait      # nothing changed, so all four finish as cached
```

There are graphs of other shapes in the [examples](examples/README.md).

## Desktop app (preview)

mshr also has a macOS app where you hand over work, watch it run and answer questions in one window. There is no download yet, so for now you build it from source.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-map-dark.png">
    <img src="docs/images/app-map-light.png" alt="The desktop app: a list of work in two projects, and the run map of one with a question waiting for the user" width="920">
  </picture>
</p>

- **Hand over work from the app.** Describe it and choose Claude Code or Codex to lead. By default you see the plan before anything starts.
- **All your work in one list.** Work is grouped by project, and a project can hold several repositories. Anything that needs your answer moves to the top.
- **See what each agent is doing.** Every running step shows its latest action on the map. Click a step for its full activity or log.
- **Large changes stay out of your folder.** The agent makes small changes right in your folder, and moves larger ones to a separate Git worktree. Those go into your folder when you apply them. You can also have every change made in a worktree.
- **Not only code.** Research or writing needs no folder: read the report, tables and pictures in the app, then save them where you want.
- **What one agent learns, the next one knows.** The agents in a project share a folder of notes and files. You can read, edit and link the notes, and undo what a task changed in them.
- **Review the code before you apply it.** Compare before and after side by side, for all steps or just one, and click a line number to tell the agent what to change.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-code-dark.png">
    <img src="docs/images/app-code-light.png" alt="The Results tab: the files the agents changed, before and after side by side" width="920">
  </picture>
</p>

To build it you need Node.js 24 or later, pnpm, stable [Rust](https://rustup.rs) and the Xcode Command Line Tools. To do the work, it uses the `claude` or `codex` command already installed on your computer. The first build takes several minutes.

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr   # skip the clone if you already have it
pnpm install --frozen-lockfile
pnpm --filter @mshr/desktop start
```

The agent leading the work edits files and runs the commands in the graph without asking each time. The [app's README](packages/desktop/README.md) (in Korean) covers the rest.

## The graph file

The graph lives in `mshr.yaml` at the root of your project. The agent usually writes it, but you can write or edit it too. Each step is a node, and there are three kinds.

```yaml
version: 1
nodes:
  build:
    run: npm run build            # run: msh runs it directly
    inputs: ["src/**", package.json]
  review:
    agent: Read the changed code and list any problems.   # agent: handed to an agent
    needs: [build]
  ship:
    approve: Deploy it?           # approve: waits for the user's answer
    needs: [review]
```

- `needs`: nodes that must finish first. Nodes that don't depend on each other run at the same time.
- `inputs`: files that affect the result. A `run` node needs this to reuse its last result when nothing changed.

The [graph file reference](docs/graph-file.md) lists every field, including retries, conditions, expanding nodes during a run, teams and budgets.

## Useful commands

The agent calls the commands that drive the graph. These are for when you want to look or step in yourself.

| Command | What it does |
|---|---|
| `msh status` | Current state, one line per node |
| `msh map --serve --open` | Live run map where you can answer questions and approvals |
| `msh show <id> --log` | Full output of one node |
| `msh why <id>` | Why a node ran again, or why it reused its last result |
| `msh rerun <id> --note "..."` | Hand a node out again with your feedback. Preview the effect with `msh impact --rerun <id>` |
| `msh stop` | Stop everything msh is running; `msh run` picks it up again. Stop subagents your agent started from its own app |
| `msh resume` | Where things stand and what to do next, for picking work up in a new conversation |

`msh --help` lists every command, and `msh <command> --help` shows just one. In a narrow window, the run map starts with [what needs your answer and the task list](docs/images/run-map-narrow.png).

## What it stores

Run history and the cache live in `.mshr/` in your project and stay out of git. A record of recently used projects, with the last graph used in each, goes in `~/.local/state/mshr/`. Work started in the desktop app is kept there too. To clear old cache entries, preview with `msh gc --dry-run` and then run `msh gc`.

Commands in `run` nodes execute on your computer with your permissions. Read a graph file from someone else before you run it.

## Learn more

- [Examples](examples/README.md)
- [Graph file](docs/graph-file.md): every node and graph field, and running in CI
- [Plugins](docs/plugins.md): what gets installed in each app and where the views appear
- Instructions the agent reads: [running a graph](skills/run-task-graph/SKILL.md) (`msh skill`), [inspecting an existing graph](skills/inspect-task-graph/SKILL.md) (`msh skill inspect`), [working with subagents](skills/run-task-graph/references/clients.md) (`msh skill clients`), [running teams](skills/run-task-graph/references/teams.md) (`msh skill teams`)
- [How it works](docs/how-it-works.md): execution, caching, assignments and the [packages](docs/how-it-works.md#packages)

## Development

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr
pnpm install --frozen-lockfile
pnpm verify       # build → refresh the plugin bundles → test
pnpm typecheck
export PATH="$PWD/bin:$PATH"   # use msh from this repository
```

[docs/README.md](docs/README.md) lists all documents. The ones for maintainers are in Korean: [AGENTS.md](AGENTS.md) for the repository rules, [docs/design.md](docs/design.md) for the full design, and [docs/releasing.md](docs/releasing.md) for releases.

## License

MIT
