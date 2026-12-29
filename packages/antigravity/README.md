# @mshr/antigravity

A client connector for [mshr](https://github.com/kickbelldev/mshr) that has [Google Antigravity](https://antigravity.google) subagents (`invoke_subagent`) do the agent nodes. Subagents appear in the Antigravity app's subagent panel and under `/agents` in the CLI, and each one calls `msh done` itself when it finishes. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh connect antigravity                     # writes .agents/agents/mshr-step{,-fast,-deep}.md
msh next --all --client antigravity --limit 2 --json   # nodes for 2 free slots, with the subagent and prompt for each
```

- Model tiers: set by `model` in the definition files (`fast` → `flash`, `deep` → `pro`, `default` → the lead's model). Each call picks the definition that matches the tier.
- Before `msh connect`, nodes go to the built-in `self` subagent. `dispatch.model` shows the requested tier, while the actual model follows the chosen agent's settings. The requested tier is also shown when a single name or the `default` entry is used instead. A definition that matches the tier exactly uses its own model.
- `workspace` is always `inherit`: msh manages the worktree for each node, so Antigravity's `branch` is not used.
- Subagents inherit the lead's command allowlist and sandbox. They must be able to run msh and write to the project's `.mshr/`.
- Client detection: the `ANTIGRAVITY_AGENT` environment variable. Without it, use `--client antigravity` or `MSHR_CLIENT=antigravity`.
- Plugin: the repository's `plugin-antigravity/` carries the same per-tier definitions. To choose a plugin agent yourself, pass its name to `--subagent` exactly as listed.
- `--subagent <type>` uses one type for every node. `--subagent fast=quick,deep=expert,default=regular` sets a type for each tier. A tier you leave out falls back to the `default` entry, then the project's definition, then the built-in agent.
- Guide for the lead agent: `msh skill clients`.

MIT license.
