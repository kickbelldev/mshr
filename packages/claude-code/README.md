# @mshr/claude-code

A client connector for [mshr](https://github.com/kickbelldev/mshr) that has Claude Code subagents (the Agent tool) do the agent nodes. The work shows up inside your Claude Code session instead of in a background process, and each subagent calls `msh done` itself when it finishes. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh connect claude-code                       # writes .claude/agents/mshr-step.md (when you don't use the plugin)
msh next --all --client claude-code --limit 2 --json    # nodes for 2 free slots, with the Agent call arguments for each
```

- Model tiers: `model: fast` → haiku, `deep` → opus, `default` (or omitted) → the lead's model. If you give a model name, its family picks the agent: haiku is fast, sonnet is default, opus is deep. A name that can't be mapped uses the lead's default model, and the task says so in `notices`.
- Subagent type, in this order: the `--subagent` the lead passes (for example the plugin's `mshr:mshr-step`, when it appears in the lead's Agent tool list), the project's `.claude/agents/mshr-step.md` (`mshr-step`), then `general-purpose`. msh can't know which plugins a session has loaded, so it doesn't guess.
- `--subagent <type>` uses one type for every node. `--subagent fast=quick,deep=expert,default=regular` sets a type for each tier. A tier you leave out falls back to the `default` entry, then the project's definition, then the built-in agent.
- Guide for the lead agent: `msh skill clients`.

MIT license.
