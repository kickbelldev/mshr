# @mshr/t3code

A client connector for [mshr](https://github.com/kickbelldev/mshr). A lead working inside a [T3 Code](https://github.com/pingdotgg/t3code) thread hands agent nodes to delegated T3 Code threads (`delegate_task`). T3 Code is a meta harness that manages threads, providers and child threads itself, so mshr decides only the graph (what runs and when) and leaves starting, showing and approving to T3. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh next --all --json                       # inside T3 Code, --client t3code is chosen for you
msh next --all --provider codex --json      # run the children on another provider (a provider instance id)
```

- One node is one child thread (a tab in the right panel). The child calls `msh done` itself when it finishes, and T3 wakes the lead's thread. After handing nodes out, the lead ends its turn instead of running `msh wait`.
- `--provider <id>` chooses the instance to delegate to. A normal dispatch returns `tool`, `server` and `arguments`. The workflow driver uses `next --all --client t3code --workflow` to also get the `selection` its steps need.
- Model tiers: `fast` and `deep` set the provider's reasoning effort option (Claude `effort`, Codex `reasoningEffort`) to low and high. If the provider's option is unknown, the task says so in `notices`. A model name is passed as is in `target.model`.
- Handing out the same assignment twice still makes one child (`clientRequestId` is the same for each assignment).
- Limits: only agents inside T3 Code can use `delegate_task`. A child can't have more permissions than its parent, and its shell has no msh environment variables (the prompt carries `-C`/`-g` and the path to msh).
- The T3 provider tables (`PROVIDER_IDS`, `DEFAULT_MODELS`, `EFFORT_OPTIONS`) are shared with the terminal adapter [`@mshr/term-t3code`](https://www.npmjs.com/package/@mshr/term-t3code).
- **Experimental: workflow driver.** `msh connect t3code --workflow` writes `mshr.ts` to the T3 workflow folder (`T3CODE_WORKFLOWS` or `~/.t3/workflows`). Without a lead, the T3 server repeats `msh wait` → `msh next --all` → an agent thread for each node → recording unfinished nodes on their behalf with the assignment token. Graph state stays in `.mshr/`. Turn on T3 Labs → Workflows, then start it with `t3 workflow start mshr --input '{"root":"/abs/project"}'`. Inputs: `provider` (default `claudeAgent`), `model` (required for a provider instance whose default model is unknown) and `limit` (a positive integer). Limits: a round must finish all the nodes it holds before the next one starts. Failed nodes, and nodes still held after their thread ended, are raised as T3 "Needs you" questions.
- Guide for the lead agent: `msh skill clients`.

MIT license.
