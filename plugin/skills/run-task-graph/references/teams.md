# mshr: teams of interactive members

Read this only when the work is large enough for several long-lived agent sessions working at once. For most work, subagents or [headless runners](runners.md) are enough.

For bigger work you can run an organization: you are the **lead**; **teams** own a feature end to end (vertical); **roles** are disciplines like frontend/backend (horizontal); **members** are long-lived interactive agent sessions in a terminal app (`--term tmux` by default; also `cmux`, `herdr`, `orca`, `t3code`; with cmux, run msh and yourself from a cmux terminal, since cmux only accepts control from processes inside it by default), each in one team with one or more roles. A human can watch and step into any member.

Decide the shape from the size of the work:
- small: no teams; do agent nodes yourself, or use subagents or headless runners
- large: a few teams, each owning disjoint files, 1-2 members each

```yaml
teams:
  data: { owns: ["src/csv.js", "src/lru.js"] }
  text: { owns: ["src/template.js"] }
org: { maxMembers: 4, maxPerTeam: 2 }
nodes:
  impl-csv: { agent: "Implement src/csv.js per SPEC.md", team: data, role: dev }
  test-csv: { run: "node --test test/csv.test.js", needs: [impl-csv], inputs: ["src/csv.js", "test/csv.test.js"], fixes: impl-csv }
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
- `msh note --role <r> "convention"` records a convention for that role. For example, `msh note --role reviewer "Check which package owns each policy."` Use `msh notes --role reviewer` to see existing conventions. Put criteria specific to one review in that node's `agent` instruction.
- Members can `msh ask --role <r> "question" --as <name> --wait`; a member with that role in another team answers, and the answer goes into the role notes.
- While a member holds a task it can also use `msh ask lead|user|<step>`, `msh tell` and `msh inbox` with its `--claim`, as `msh work` prints. Use `--role` to ask a discipline rather than whoever works on a step; that question becomes a node of its own.
- For long or multi-line text (an interface description, a question, a summary), write it to a file and pass `--file <path>` to `note`, `ask`, `done` or `fail`. Shell arguments containing `>`, quotes or newlines make the member's agent stop for a permission prompt.

Members loop on `msh work --as <name>` by themselves; msh types a reminder into idle members when work for them is ready. Each member started by `msh members up` is one session: its terminal carries the session id (`MSHR_SESSION`), so an old terminal of a stopped member cannot take or see the new session's work. A member you register yourself (`msh work --as <name> --team t --role r` outside a member terminal) gets a session id in the output and passes `--session <id>` on later calls. A node with `team` (and optional `role`) goes only to a member of that team with that role. With the host runner, agent nodes with neither a team nor a role go to the lead (`msh next`).

When `msh wait` says the team setup needs a decision, read the signals and act:
- team has ready nodes but no suitable member: `msh members up --team <t> --role <r>` or `msh assign <node> --team <other>`
- one team has a queue while members elsewhere are idle: `msh move <member> --team <t>` (applied after its current node) or `msh assign`
- a node changed files owned by another team: review it, or reassign follow-up work to the owner
- a member needs a person (folder trust dialog, permission prompt): tell the user which member and what it asks; you cannot answer it for them
- a question (`ask-N`) is stuck: either everyone who could answer is busy (after a minute), or they are all waiting for answers to their own questions (a deadlock, reported at once). Answer it yourself: `msh next ask-N`, then the `msh done ask-N --claim <token> --summary "<answer>"` command it prints (or `--file`); answering one question of a deadlock usually frees the rest
- `msh team add <name> --owns <glob>` / `msh team rm <name>` to reshape teams (a team with live members cannot be removed); `msh team merge <a> --into <b>` when two teams keep touching each other's files or waiting on each other: owns, nodes and members move to `b`, and work in progress keeps going; `msh assign <node> --lead` to take a node back

Before the first `msh members up` in a folder, tell the user: a new agent session usually asks them to trust the folder once per member, and they need to answer it (the hint `msh members up` prints says where to look).

Isolation: by default members share the project folder. With `org: { isolation: worktree }` (or `isolation: worktree` on one team) each member, and each headless agent node, works in its own git worktree outside the project; its changes reach the project folder only when the task finishes (`msh done`), all at once. If they conflict with what changed meanwhile, the node fails with the conflicting files and you decide (usually `msh rerun <id>`, which starts again from the current tree). `org.share` lists paths linked into each worktree (default `node_modules`). If preserving unapplied changes fails during cleanup, msh keeps that worktree in `.mshr/kept-worktrees.json`; list them with `msh worktrees` and retry cleanup after fixing the issue with `msh worktrees clean`.

`msh wait` keeps waiting while members are working on claimed nodes, so you do not need your own polling loop. Start enough members up front for the parallel work you planned (a member started later only helps with nodes nobody has claimed yet).

`msh org` also lists members with nothing left in their team; it does not wake `msh wait` (waiting members cost almost nothing). Move them with `msh move` if another team has more parallel work than members, and stop them all with `msh members down` at the end.

Guardrails: member limits (`org.maxMembers`, default 8; `org.maxPerTeam`, default 4) and non-overlapping `owns` are enforced. Stop members with `msh members down` when done.
