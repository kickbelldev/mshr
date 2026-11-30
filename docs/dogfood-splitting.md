# Splitting check: before and after the reshape work

Question: do the new splitting guidance, the plan hints and the run-time reshaping (d878cb6) make a lead split work better than the previous version (dc54a29)?

Setup: a small library (`ledger-kit`) with 14 failing tests across five modules (money, dates, csv, ledger, report). `ledger` and `report` import `money`, so one bug in money also breaks ledger tests. One headless lead (`claude -p`, Sonnet) per run, with the mshr skill and msh build of that version, the same prompt, and Sonnet/Haiku headless runners. One run per cell, so treat the numbers as anecdotes, not statistics.

## Run 1: one test file per module, the lead may read code

| | before (dc54a29) | after (d878cb6) |
|---|---|---|
| agent nodes | 5 (one per module) | 5 (one per module) |
| check after every agent, with `fixes` | yes | yes |
| agents running at once | 3 | 3 (runner limit) |
| agent runs | 5 | 5 |
| graph time | 31 s | 30 s |
| tests | 17/17 | 17/17 |

No difference. When the parts are visible in the file layout, both versions split one agent per module. The new plan hint fired wrongly here: it counted files the node was told only to read (`src/money.js is already fixed; do not edit it`) and the test file. Fixed: the hint now counts only files the node is asked to change.

## Run 2: all tests in one file, the lead may not read src/ or test/

| | before (dc54a29) | after (d878cb6) |
|---|---|---|
| agent nodes | 5 | 5 (`each` template) |
| shape | 3 in parallel, then ledger, then report (chain) | all 5 independent |
| agent runs | 12 | 7 |
| most tries on one node | 4 | 3 |
| graph time | 91 s | 39 s |
| lead time | 114 s | 59 s |
| tests | 17/17 | 17/17 |

The after-lead wrote a flat fan-out with a per-module check and `fixes`; the before-lead serialised ledger and report behind everything else. Most of the before-run's extra runs came from a broken check command (`node --test test/`) that the lead patched later, which is a lead mistake more than a skill difference. The after-run's retries came from the hidden money → ledger dependency: the ledger agent reported `FAILED`, the lead added the edge and reran it.

## What this says

- Splitting into one agent per deliverable with its own check is now the default behaviour in both versions on tasks with an obvious structure. The adapters run that split too little ("fix whole adapter") had no such structure in its file layout, and no `fixes` at the time.
- The newer version ran less and finished faster on the harder setup, mostly by not chaining independent work.
- Neither lead used `each: { from }` or a planner node: both triaged by running `npm test` themselves and wrote the list into the graph. Run-time reshaping is covered by unit tests but has not been chosen by a lead yet.
- Agents without a shell cannot run the check, so a hidden cross-file cause shows up as a `FAILED` line and a rerun. The `fixes` note carries the check output, which helped here.
