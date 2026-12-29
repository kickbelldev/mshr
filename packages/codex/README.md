# @mshr/codex

A client connector for [mshr](https://github.com/kickbelldev/mshr) that has Codex subagents do the agent nodes. Subagents appear as threads in the Codex app and CLI (`/subagents`), and each one calls `msh done` itself when it finishes. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh connect codex                        # writes .codex/agents/mshr_step{,_fast,_deep}.toml
msh next --all --client codex --limit 2 --json     # nodes for 2 free slots, with the agent type and message for each
```

- Model tiers: each tier has its own custom agent (`fast` → low reasoning effort, `deep` → high). This is because choosing a model when starting a subagent is reported to be blocked in some versions.
- Before `msh connect`, nodes go to the built-in `worker` agent, and the tier is passed only as a `reasoning_effort` hint. With `--subagent <type>`, that agent is used, and `reasoning_effort` is passed too when the node has a tier.
- Subagents inherit the lead's sandbox and approval settings. msh must be able to write to the project's `.mshr/`.
- `--subagent <type>` uses one type for every node. `--subagent fast=quick,deep=expert,default=regular` sets a type for each tier. A tier you leave out falls back to the `default` entry, then the project's definition, then the built-in agent.
- Guide for the lead agent: `msh skill clients`.

MIT license.
