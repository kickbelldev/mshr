# @mshr/core

The task graph engine of [mshr](https://github.com/kickbelldev/mshr): graph model, validation, edits, scheduler, cache and state storage. Most people use it through the `msh` command ([`@mshr/cli`](https://www.npmjs.com/package/@mshr/cli)). Use this package directly to build your own adapter or tool.

- Graph model, validation and patches: `validateGraph`, `preparePlan`, `applyPatch`, `patchGraph`, `planWarnings`, `evalCondition`, `nextReshape`
- Scheduler, cache and runners: `runWorker`, `workerMain`, `cacheKey`, `explainNode`, `resolveNodeRunner`, `buildPrompt`, `agentSummary`, `budgetUse`
- Assignments, sessions and worktrees: `decide`, `transition`, `claimNext`, `completeAgent`, `failAgent`, `joinSession`, `startSessions`, `stopSessions`, `keptWorktrees`, `retryKeptWorktrees`
- Client assignments: `claimForClient(store, connector, { ctx, limit })` builds the prompt and dispatch for each node. If it fails partway, it gives back every assignment claimed in that call. `parseSubagent` and `pickSubagent` share the rules for choosing between a single name and per-tier names.
- Waiting and run map data: `pollWait`, `buildMapData`, `paceOf`, `Store`, `deriveState`
- Extension interfaces and subpaths: `TerminalAdapter`, `ClientConnector`, `UpperLayer`, `@mshr/core/latest` (`Latest`)

The core runs one graph at a time. Projects, works started from the desktop app, and the places skills live are in [`@mshr/project`](https://www.npmjs.com/package/@mshr/project). Without it, the core does not find skills named on a node.

[How mshr works](https://github.com/kickbelldev/mshr/blob/main/docs/how-it-works.md) explains the design. The full [design document](https://github.com/kickbelldev/mshr/blob/main/docs/design.md) is in Korean.

MIT license.
