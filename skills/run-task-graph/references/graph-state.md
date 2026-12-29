# Graph state and maintenance

- State lives in `.mshr/` at the project root. msh writes `.mshr/.gitignore` so git skips it; no entry in the project's `.gitignore` is needed. Files that git already tracks stay tracked: `git rm -r --cached .mshr` drops them.
- `msh gc` prunes cache entries no node uses (older than `--days`, default 7), run files of removed nodes and earlier claims, and orphaned `refs/mshr/clean`/`refs/mshr/plans` git refs. Run `msh gc --dry-run` first to see the list. It keeps `refs/mshr/kept/*` (unapplied work saved from member or runner worktrees) and only counts them; pass `--kept` only after checking them with `git for-each-ref refs/mshr/kept`, or when the user says to drop them.
- `msh stop` ends every command and headless agent msh is running, returns their nodes to pending, and holds the graph: edits and `msh done` start nothing new until `msh run`. It does not stop members or client subagents; they keep their nodes. `msh stop <id>` ends only that node, which counts as failed without retrying until `msh rerun <id>` or `msh run`. `msh rm <id>` also ends a running node. Ctrl-C on `msh run --foreground` works like `msh stop`.
- If a worker was killed, the next `msh run` ends the commands it left behind before starting them again; `msh stop` ends them without starting anything. On Windows leftover commands are not tracked.
- `msh plan` replaces the whole graph and is refused while a run is in progress; use the edit commands then. Planning a graph from a different file than the current one is refused unless you pass `--replace`.
- Several graphs side by side (e.g. the project's build graph plus a graph for one task): `msh plan graphs/task.yaml -g task`, then `msh -g task <command>` or `export MSHR_GRAPH=task`. Each named graph has its own state, cache and members.
- A graph named `@<id>` was started in the mshr desktop app. Its state is in `~/.local/state/mshr/works/<id>/`, not in `.mshr/`, and `msh -g @<id>` works from any folder.
- `msh -C <dir> <command>` targets the project at `<dir>`, ignoring inherited `MSHR_ROOT`/`MSHR_GRAPH` from the environment.
- `msh <command> --help` shows just that command's usage.
- Edit commands change the loaded graph, not your YAML file. `msh export <file>` writes the current graph back when you want to keep the edits.
- `msh run` during a run keeps assignments: a node someone holds is not handed out again, unless re-evaluating its dependencies gives a different result. If the holder is gone, `msh release <id>` puts the node back.
- When a node is ready for you and another failed, `msh wait` says `agent node ready` first and reports the failure on the next call, after you claim. It reports a failure once; the same node failing again with the same output does not wake it again (it still shows in `msh status`).
- One lead per checkout. Two leads running `msh` on the same directory share one state and fight over it. Give each lead its own git worktree, or its own named graph (`-g`).
- A failed node blocks only its descendants. Independent branches keep running.
