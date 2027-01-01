# Graph file

English · [한국어](graph-file.ko.md)

For graphs you can run right away, see the [examples](../examples/README.md).

The default file is `mshr.yaml` at the root of your project. JSON works too.

```yaml
version: 1
nodes:
  install:
    run: pnpm install --frozen-lockfile  # checked every time, so a deleted install folder is restored
  build:
    run: pnpm build
    needs: [install]
    inputs: ["src/**", tsconfig.json, package.json, pnpm-lock.yaml]
    outputs: ["dist/**"]     # test reads dist/, so it runs again when the build result changes
  test:
    run: pnpm test
    needs: [build]
    inputs: ["src/**", "test/**", package.json, pnpm-lock.yaml]
    optional: true           # a failure doesn't block review, which explains the cause
  review:
    agent: Read the test results and explain what caused any failures.
    needs: [test]
```

## Completion in your editor

Put this at the top of the file to get field names, descriptions and error marks while you write:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/kickbelldev/mshr/main/docs/graph.schema.json
```

- **VS Code:** install the [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml) by Red Hat.
- **Zed:** nothing to install.
- **JetBrains IDEs:** write `# $schema: <the same address>` instead.
- **A graph in JSON:** add a top-level `"$schema"` field with the same address. msh ignores it.

The editor checks the shape of the file and marks unknown fields, like `msh plan --strict`. Whether the nodes, teams and runners you name exist, and whether the graph has a cycle, only `msh plan` can tell. The address follows the latest version of mshr, so an older `msh` may not know a field it suggests.

## Node fields

There are three kinds of node: `run` (the runtime runs it in a shell), `agent` (handed to an agent) and `approve` (waits for the user's approval). Each node uses exactly one of them.

**Basics**

| Field | Value | Description |
|---|---|---|
| `run` | string | A shell command. msh runs it directly. |
| `agent` | string | Instructions for an agent. |
| `approve` | string | What to ask the user. Later nodes wait until the answer is recorded with `msh approve` or `msh reject`. Before asking, msh repeats the checks and `review:` steps whose files changed since they passed. The approval covers the files that it and the nodes before it list in `inputs` or `outputs`, and the `inputs` of the `run` nodes after it. If one of these files changes, or a node before it runs again, msh asks again before going on; files that the approved steps change themselves don't count, so list what a `run` node changes in its `outputs`. If another covered file changes while it runs, msh asks before the next command. One approval lets the `run` nodes after it succeed once: calling `msh run` again doesn't repeat them, even without `inputs`. This includes `run` nodes that follow through other `run` nodes, but not those after an `agent` node. |
| `options` | list \| map | Choices for an `approve` node, 2 to 6. The user has to pick one to approve, and it becomes the node's result. See [Letting the user choose](#letting-the-user-choose). |
| `recommend` | one of `options` | The choice you suggest. It is marked, not picked in advance. |
| `title` | string | A short name shown prominently in the map in place of the id. In the terminal (`msh status`, `msh resume`) and in subagent names it appears together with the id. Changing it doesn't invalidate the cache. |
| `needs` | list of ids | Nodes that must finish first. List only real dependencies; unnecessary ones reduce parallelism. |
| `inputs` | list of globs | Files that affect the result. They are part of the cache key. **A run node is cached only if it has `inputs`** (or follows an approval, see `approve`). Use `inputs: []` if it depends only on its `needs`. For test and check nodes, list the source and test files they read. An agent node is cached even without `inputs`, so list the files its instructions rely on, such as a spec. Otherwise it won't run again when you edit them. |
| `cwd` | path | Folder to run in, relative to the project root. |
| `env` | map | Extra environment variables. An ordinary `run` doesn't inherit `MSHR_GRAPH` and `MSHR_ROOT` from its parent. To open the same graph from a command, pass `-C` and `-g`, or set the two variables here. |
| `envInputs` | list of names | Outside environment variables that affect the result, for example `[NODE_ENV, API_URL]`. The node runs again when a value changes. The cache can't see changes to variables you don't list. `msh plan` warns when a cached command uses a `$NAME` that isn't listed. Only a hash is recorded, never the value. |
| `timeout` | seconds | Time limit for a run node. Set it on commands that can hang, such as servers, watch modes and network calls. |
| `fingerprint` | `log` (default) \| `exit` | Which output hash later nodes use for caching. `exit` looks only at the exit code. Use it for commands whose output differs every time, such as tests that print timings. Don't use it in front of an agent node that reads the output (`msh plan` warns about this). |
| `outputs` | list of globs | Files this node produces, for example `["dist/**"]`. The node fails if none of them appear. If their content changes, later nodes run again even when the log is the same. If the files were deleted or changed, a `run` node runs again even when it has a cached result. Works on agent nodes too, but edits to their files are kept: the agent doesn't run again, and later nodes run with the edited files. If one of the files was deleted, the agent runs again. A later node may change these files too (write a draft, then improve it): its changes don't make the earlier node or the later node run again, and edits you make after that are kept even if the earlier node is a `run` node. List the files it changes in its own `outputs`, so msh can tell them from your edits. |
| `report` | regular expression | Picks the lines to put in the summary, for example `"PASS\|FAIL"`. Without it, the summary is the last few lines. |

**Failures and retries**

| Field | Value | Description |
|---|---|---|
| `retries` | number | How many times to run again automatically after a failure (default 0, or 2 with `fixes`). A headless agent whose `result` is missing or doesn't match gets one more try by default, even with `fixes`; `retries: 0` without `fixes` turns that off. An agent node gets the failure summary as feedback. |
| `fixes` | id or list of ids | When this node (usually a check) fails, the listed upstream nodes run again with the check's output attached as a note. It stops early if the check fails twice with the same output. |
| `optional` | `true` | A failure doesn't block later nodes. For advisory lints or tests you expect to fail. |

**Many nodes at once**

| Field | Value | Description |
|---|---|---|
| `each` | list of maps | Creates one node per item. The node id must contain a `{name}`, for example `research-{tool}`. Writing `research-{tool}` in another node's `needs` waits for all the nodes it created. |
| `each` | `{ from: <id>, path: <location> }` | Expands during the run: creates one node per item of the list in the `from` node's result (JSON). If the list changes, it expands again, and items that stayed the same keep their cached result. Object items provide `{field}`, and every item provides `{item}` and `{index}`. |
| `vars` | map | Replaces `{name}` in instructions, commands, `options`, `inputs`, `needs` and `fixes`. `{id}` is the node id. |

Inside `[ ]` or `{ }`, put quotes around any value that contains `{name}`; otherwise YAML reads it as a map. In `run`, each value is inserted as one quoted shell word.

**Results and branching**

| Field | Value | Description |
|---|---|---|
| `result` | JSON Schema or string | The structured result (JSON) this node leaves behind. With a [JSON Schema](#checking-a-result), msh checks the result when the node finishes. A string only describes it, and msh checks just that there is a result. A run node writes JSON to the file `$MSHR_RESULT`, a headless agent is told to do the same, and an interactive agent uses `msh done <id> --result '<json>'`. Later agent nodes see it in their prompt, and run nodes read it from the JSON file `$MSHR_UPSTREAM`. |
| `when` | condition | If false, the node is `skipped`. Example: `{ from: judge, path: verdict, equals: needs-work }`. Compare with `equals`, `notEquals` or `in: [...]`, or leave the comparison out to test whether the value is truthy. `from` must be in `needs`. If every node it waited for was skipped, this node is skipped too. |
| `planner` | `true` | The result is a change to the graph, `{ "ops": [...] }`, with the same operations as `msh patch`. The engine applies it when the node finishes. It can't change itself or the nodes before it. |

**Running agent nodes**

| Field | Value | Description |
|---|---|---|
| `runner` | runner name \| `host` | Who handles an agent node. With `claude`, `codex` or a name defined in the graph's `runners`, msh starts headless agents and runs them in parallel. With `host`, the host agent takes it with `msh next`. If omitted, it uses the team's `runner` (when the node has a team) or the graph's `runner` (when it doesn't), and otherwise `host`. |
| `model` | `fast` \| `default` \| `deep` \| model name | Model for an agent node. The built-in `claude` runner maps fast→haiku and deep→opus, and `codex` maps them to low and high reasoning effort. Runners you define receive `$MSHR_MODEL_TIER` and `$MSHR_MODEL`. The lead client's subagents (`msh next --all`) use the same tiers. Changing it runs the node again. |
| `web` | `true` \| `false` | Lets an agent node that msh starts look things up on the web. It is off by default. The built-in `claude` runner then allows `WebSearch` and `WebFetch`, and `codex` searches live pages (`web_search=live`) instead of what your Codex settings say. Runners you define receive `$MSHR_WEB`, `1` or empty. With `host`, the host agent's own settings decide. In the desktop app, `true` can't open the web when you turned it off for the work. Changing it runs the node again. |
| `maxAge` | `30m`, `12h`, `7d` | How long the result of an agent node stays good. Without it, msh reuses the result for as long as the instruction, `inputs` and upstream results stay the same, so a web search from last month is not repeated. Once every node has finished, the next `msh run` or `msh plan` starts a new run, and an older result is looked up again. A run that stopped or failed halfway continues with what it already has, however old. Adding nodes to a finished graph or `msh rerun` on another node doesn't look again either. For a daily run, leave some room: `12h`, not `1d`. Changing it doesn't run the node again by itself. |
| `skills` | list of names | Skills to give this agent node (e.g. `[frontend-design, my-plugin:charts]`), by the names `msh skills` lists. The step's prompt gets each skill's name, its description and where to read it. When a skill's content changes, the node reruns. |
| `team` | team name | The team responsible for this node, usually one per feature. A member of that team handles it. |
| `role` | role name | The role it needs, a discipline such as frontend or backend. Without a team, a member of any team who has the role can take it. |
| `review` | role name | Adds a `<id>-review` node, where a member of another team with this role reviews the work once it is done. An automatic review reuses its cached result only when the Git changes under review are the same. It reviews again if the review runs in isolation or msh can't determine what is under review. |

For lists that expand during a run, use unique keys made mostly of lowercase letters and digits. `src/a.ts` and `src-a.ts`, for example, turn into the same id. If two items collide, msh shows their positions and the id, and stops expanding. If the order of the list is fixed, `{index}` works too.

### Checking a result

Write `result` as a [JSON Schema](https://json-schema.org/) (2020-12) when later nodes rely on its fields:

```yaml
research:
  agent: Find tools that compete with ours.
  result:
    type: object
    required: [tools]
    properties:
      tools:
        type: array
        items:
          type: object
          required: [name]
          properties:
            name: { type: string, description: npm package name }
            stars: { type: number }
compare-{name}:
  agent: "Compare {name} with ours."
  each: { from: research, path: tools }
```

- **List the fields you need in `required`.** In JSON Schema, a field that isn't listed there may be missing. `msh plan` warns about a schema that has fields but no `required`.
- **`msh plan` checks the readers too.** It refuses an `each` or `when` that reads a field the schema doesn't declare, an `each` on something that isn't always a list, and a `when` that compares with a value the field can never have.
- **A result that doesn't match is not accepted.** `msh done` says what is wrong, records nothing and keeps the assignment, so the agent can correct the JSON and run it again. A headless agent is started once more with the same explanation. A run node fails, with the explanation in its summary.
- Unknown keywords are errors, so a misspelled one isn't silently ignored. `format` is not checked.

### Letting the user choose

Give an `approve` node `options` when the user should pick one of several:

```yaml
layout:
  approve: Which layout should we build?
  needs: [draft-sidebar, draft-tabs]
  options:
    sidebar: Sidebar on the left. More room for long menus.
    tabs: Tabs on top. Better on small screens.
  recommend: sidebar
build-sidebar:
  agent: Build the sidebar layout.
  needs: [layout]
  when: { from: layout, equals: sidebar }
build-tabs:
  agent: Build the tab layout.
  needs: [layout]
  when: { from: layout, equals: tabs }
```

- **The result is the name on the left**, here `sidebar` or `tabs`, and the user sees the text on the right. With a list, such as `options: [staging, production]`, the text is also the result.
- **Branch with `when`.** `msh plan` refuses a `when` that compares with something that isn't one of the options. A node that only needs to know the choice can leave `when` out: it gets the choice and the user's comment like any other result.
- **The user picks on the run map or in the desktop app, or tells the lead**, who records it with `msh approve layout --ask <ask id> --option sidebar --answer "..."`. An approval without a choice is not recorded.
- **To turn down every option, the user rejects.** That works as it does without `options`.

## Graph fields

| Field | Description |
|---|---|
| `version` | Always `1`. |
| `title` | One line that says what was asked for. It names the run in the list of runs and on the map. Without it, they show the graph name or the project folder. |
| `nodes` | Node id → node definition. |
| `runner` | Default runner for agent nodes. |
| `budget` | Limit on headless agent runs: `{ usd, agentRuns }`, counted since the last plan and including retries. When it is reached, msh starts no more agent runs and `msh wait` reports it. Raise it with `msh budget --usd 10`. Set one when you leave a graph running unattended. |
| `runners` | Runner definitions. Name → a command string, or `{ command, max }` where `max` limits how many run at once (default 3). The prompt arrives on stdin and in `$MSHR_PROMPT_FILE`. You can override the built-in `claude` and `codex`. |
| `teams` | Team name → `{ owns: [glob], runner, isolation, description }`. The `owns` of different teams can't overlap. |
| `org` | Limits for teams: `maxMembers` (default 8), `maxPerTeam` (default 4), `isolation` (`shared` by default \| `worktree`) and `share` (paths to link into each worktree, `node_modules` by default). |

## Strict checking and CI

`msh plan` warns about a field it doesn't know, in the graph itself as well as in a node, a team, a runner, `budget`, `org`, `when` and `each`. With `--strict`, these are errors. Top-level fields that start with `x-` are never reported, so you can keep values for YAML anchors there. In CI, `msh run --foreground --strict --json` exits according to `outcome`: 0 when everything finished, 1 when a required node or a graph expansion failed, and 3 when the graph is incomplete, for example because a node is waiting to be taken. Without `--strict`, `run --foreground` exits 0 even if a node failed.
