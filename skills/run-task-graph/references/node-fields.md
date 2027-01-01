# Graph node fields

- `run`: shell command, executed by msh. Or `agent`: a task requiring judgment. Or `approve`: a question for the user. Exactly one.
- `approve: "<question>"`: later nodes wait until the user agrees. msh does not hand it to an agent: `msh wait` reports it, the lead asks the user and records the answer with `msh approve` or `msh reject`. A rejection is a failure, or with `fixes: <node>` it reruns that node with the reason, without a retry limit. The approval lasts while nothing before it runs again; after that, after `msh rerun`, or in a new plan, msh asks again. The nodes after it then run again too. One approval lets the run nodes after it succeed once: `msh run` does not repeat them even without `inputs`. This covers run nodes linked to the approval directly or only through other run nodes, not checks after an agent node. To repeat one on purpose, use `msh rerun`, and ask the user first. If a file listed in `inputs` or `outputs` of this node or a node before it changes while the question is open, `msh approve` records nothing: the `run` nodes that list that file run again, then msh asks again. msh cannot see other files change, so give every check its `inputs`, and add `inputs` here for files the user is approving that no upstream node lists. It takes only `options`, `recommend`, `title`, `needs`, `inputs`, `when`, `fixes`, `each` and `vars`.
- `options: [a, b]` or `options: { value: "what the user sees" }` (approve nodes, 2 to 6): the user must pick one to approve, and its value becomes the node's result. Read it with `when: { from: <node>, equals: <value> }`, without `path`. `recommend: <value>` marks the one you suggest.
- `title`: a short human-readable name ("Build the parser"). `msh map`, the plugin views, `msh status` and subagent names show it next to the id. Keep ids short and stable; titles can change without invalidating the cache.
- `needs`: ids that must succeed first. List only real dependencies; extra edges remove parallelism.
- `inputs`: file globs that affect the result. **A run node is cached only if it declares `inputs`** (use `inputs: []` when it depends only on its `needs`). Without `inputs` it always runs, unless it follows an approval (see `approve`).
  For test and check nodes, list the source and test files they read (`inputs: ["src/**", "test/**"]`), not `[]`. With `[]` the node stays cached when someone edits those files outside the graph, and you get a stale pass.
  Files edited while a run node is running make its result unreliable, so msh reports the success without caching it and checks again on the next run.
- `envInputs`: names of inherited environment variables that affect the result (`envInputs: [NODE_ENV, API_URL]`). The node reruns when a value changes. The cache cannot see changes to variables you do not list. `msh plan` warns about an unlisted `$NAME` in a cached `run`, but not about variables a script reads itself. A worker that is already running keeps the environment it started with. Only a hash of each value is recorded.
- `outputs`: file globs the node produces (`outputs: ["dist/**"]`). Declare them on build and codegen nodes whose files later nodes read. Then a run that produces none of them fails, later nodes rerun when the files change even if the log is the same, and a cached node runs again when its files were deleted or edited. Agent nodes can declare them too (`msh done` is refused until the files exist). Edits to an agent node's files are kept: it is not run again, and the nodes after it run with the edited files. Declare the documents and other files the user may edit. To have the agent write them again, use `msh rerun <id> --note "..."`; it is told which files were edited. When a later node changes an earlier node's files (write a draft, then improve it), list those files in the later node's `outputs` too. Its changes then do not make either node run again, and msh can tell them from the user's edits.
- For agent nodes, list the files the instruction works from (a spec, a brief) in `inputs`. Agent nodes are cached by their instruction and upstream results, so without it an edited SPEC.md reuses the old result. Do not list the files the node writes. When an agent node runs again, the nodes right after it rerun if its summary or the project's files (as Git sees them) differ, or if msh cannot read the Git state. With `outputs` declared, only those files count.
- `maxAge: 1d` (agent nodes; minutes, hours or days: `30m`, `12h`, `7d`): how long the result stays good. Set it when the answer changes over time although the instruction does not: news, prices, versions, anything looked up on the web. Without it the old result is reused for good. After all nodes have finished, the next `msh run` or `msh plan` does the node again if its result is older. An unfinished run keeps the result however old it is, so resuming after a stop or a failure does not repeat the research; neither does adding nodes. For a graph run every day use `12h`, since `1d` may fall just short. To look again right now, use `msh rerun <id>`.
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
- `result`: the node hands structured data (JSON) to later nodes. Write it as a JSON Schema, and msh checks the result when the node finishes:
  ```yaml
  judge:
    agent: Review the draft.
    result:
      type: object
      required: [verdict, problems]        # fields not listed here may be missing
      properties:
        verdict: { enum: [ok, needs-work] }
        problems: { type: array, items: { type: string }, description: "one sentence each" }
  ```
  List every field a later node reads in `required`, and say what a field holds in `description`. `msh plan` also checks each `each.path` and `when` against the schema. A result that does not match is refused with the reasons: `msh done` records nothing, so correct the JSON and run it again; a headless agent gets one more try. `result: "<text>"` only describes the JSON and is not checked.
  A run node writes JSON to `$MSHR_RESULT`; a headless agent is told to; an interactive one passes `msh done <id> --result '<json>'`. Later nodes see it in their prompt, run nodes in the JSON file `$MSHR_UPSTREAM`.
- `each: { from: <node>, path: items }`: expand at run time, one node per item of that node's result list (object items give `{field}`, every item gives `{item}` and `{index}`). If the list changes on a later run, msh re-expands: new items get nodes, gone items are removed, unchanged items keep their cached result. `needs: ["fix-{file}"]` waits for whatever the list turned out to be.
- `planner: true`: the node's result is `{ "ops": [...] }` (add, replace, remove, rewire, as in `msh patch`) for the graph after it. msh applies it when the node finishes. It cannot change itself or the nodes before it.
- `when: { from: <node>, path: verdict, equals: needs-work }` (or `notEquals`, `in: [...]`, or just `from`/`path` for "is set"): run only if true, otherwise the node is `skipped`. A node whose needs were all skipped is skipped too; a node with at least one need that ran still runs.
- `optional: true`: if it fails, later nodes go on anyway (e.g. an advisory lint).
- `report`: a regex that picks the lines for the summary (e.g. `report: "SMOKE|PASS|FAIL"`). Use it when the useful line is not near the end of the output.
- `cwd`, `env`, `timeout` (seconds). Set `timeout` on anything that might hang (servers, watch modes, network). `msh status` shows how long a running node has been going.
- `skills: [name, ...]` on an agent node: skills on this computer, by the names `msh skills` lists. A plugin's skill is written `plugin:skill`. When two places have the same name, the nearest one is used: this repository, then its project in the mshr app, then the user's own. The step's prompt names each skill, says when it is for and where to read it. Give a step only the skills its work needs. The node reruns when a skill's content changes. A skill that is not on this computer makes `msh plan` fail, so leave it out or ask the user.

Shell commands start without inherited `MSHR_ROOT` and `MSHR_GRAPH`. To target another graph from a command, pass `msh -C <dir> -g <name>` or set those variables in the node’s `env`. Headless agents receive their graph context.
