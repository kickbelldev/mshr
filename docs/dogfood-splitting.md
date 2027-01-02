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

## Run 3: getting leads to fan out inside the graph

Same setup as run 2, with the skill changed to say "do not find the list yourself; make it a node and expand from its result", and an example of a `tests` → `triage` → `fix-{file}` / `check-{file}` graph.

| | run 2 after (static list) | 3a | 3b | 4a | 4b |
|---|---|---|---|---|---|
| used `each: { from }` | no | yes | yes | yes | yes |
| agent runs (incl. triage) | 7 | 15 | 15 | 10 | 12 |
| graph time | 39 s | 93 s | 109 s | 78 s | 137 s |

All four leads with the new guidance wrote a triage node and expanded from it. They ran more agents than the static version, for reasons that were mostly fixable:

- 3a's checks ran the whole suite, so each check failed on the other items' unfinished work and sent its fix back for nothing. The skill's own example did that. Now the example's checks run only that item's tests, using a pattern the triage node returns.
- 3b, 4a and 4b wrote a check command that does not run on this Node version (`node --test … test/`). `fixes` then fed the same error back to the fix agents twice. Now a check that fails exactly as on its previous try is not sent back again, and the skill says to try one check by hand before `msh run`.
- The money → ledger/report dependency was still found only by failing, as in run 2.

Rerun after the work was done (4a): with `src/csv.js` broken again, `msh run` re-ran `tests` and `triage`. Triage returned one item, the four other branches were removed, and one fix agent ran. 13 nodes became 5 and the suite passed again. This first needed two fixes:

- All four leads put `fingerprint: exit` on the `tests` node, which hid the changed output from `triage`, so the old list came back from the cache. `msh plan` now warns when `fingerprint: exit` sits in front of an agent node that reads the output.
- Send-back rounds were counted since the plan, so a check that had passed earlier and failed again got no rounds. They are now counted from its last pass.

Also fixed along the way: template instances whose value is a path (`src/a.js`) got broken `needs`/`fixes` ids; agent prompts now give the path of an upstream run node's full output, because the summary keeps only a few error lines; `msh wait` no longer wakes for an `optional` node's failure.

## Checking the plan hints against recorded runs (2027-01-01)

The event logs in [runs](runs) were replayed to see what splitting cost and what the plan hints said about those graphs.

| run | length | nothing running while a failure was open | `fixes` |
|---|---|---|---|
| cloud-research | 484 s | 184 s (38%) | no |
| mshr-cmux-adapter | 799 s | 270 s (34%) | no |
| mshr-adapters-adapters | 1236 s | 326 s (26%) | no |
| cloud-content | 203 s | 39 s (19%) | no |
| cloud-research2 | 195 s | 0 s | yes |

- The largest loss was not a bad split. It was a failed check waiting for someone to send the work back. The four runs without `fixes` are older than the field, and part of their waiting was a person deciding or a missing permission, so `fixes` would not remove all of it.
- Splitting work that runs in sequence paid off when each part had its own check: in cloud-research2 the report was written again alone (39 s) and the comparison before it was kept.
- The old hint to split a node that names three files or has a long instruction fired on five nodes in these graphs. All five made one result; the other files were ones to read, or a test that only passes together with the code. The hint now looks for parts that can be checked separately.
- For cloud-research the hints now say to give each research node its own check with `fixes`. cloud-research2, written by hand after that run, has that shape and gets no hint about its split.
- Whether one agent does small pieces faster than several was not measured here. It was later, and it does: see [dogfood-efficiency.md](dogfood-efficiency.md) (in Korean).
