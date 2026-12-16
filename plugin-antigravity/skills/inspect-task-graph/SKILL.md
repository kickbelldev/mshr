---
name: inspect-task-graph
description: Inspect an existing msh graph at handoff, diagnose stalled or failed work, and preview the impact of rerunning a node or applying a graph patch.
---

# Inspect an existing graph

Use the project directory and graph name from the handoff. For example, `msh -C /path/to/repo -g release resume` reads the release graph there. Keep that target on subsequent commands. Use `--json` for structured inspection results.

## Pick up a run

1. Run `msh resume` to read the handoff and identify the next action.
2. Use `msh status` for node states and `msh show <id>` for a particular result. Read `msh show <id> --log` when its summary omits the failure detail.
3. Use `msh doctor` to check for changed files outside all declared inputs, empty input sets and missing or altered outputs. It checks the loaded graph. A file covered by one node may still be missing from another node's inputs. Git coverage is unavailable outside a repository. Removed paths are reported separately.
4. Use `msh why <id>` to explain a cache decision. To show the user the graph and timeline, call `mshr_map` with the project directory and graph name, or use `msh map --open`.

## Preview a change

Run `msh impact --rerun <id>` to see the scope of a proposed rerun. For a graph edit, prepare the operations you intend to apply and preview the same file:

```sh
msh patch ops.json --dry-run --json
```

For example, this patch links review to both checks:

```json
[{"op":"rewire","id":"review","needs":["parser-tests","cli-tests"]}]
```

The forced nodes bypass the cache. Other nodes in the reset list are reevaluated and may reuse cached results. Check released claims and the current revision before applying the change. The preview does not reserve that revision.

Report the affected nodes and the reason for the proposed change. To carry out an authorized edit, apply the reviewed file with `msh patch ops.json`. To send a finding back to an assigned step, use `msh rerun <id> --note "..."`. Read `msh skill` for the dispatch and completion loop.
