# Handoff: finish the cmux terminal adapter for mshr (run inside cmux)

You are a Claude Code session started **inside a cmux terminal** in `~/dev/mshr`. You are continuing work that a previous session could not finish because it ran outside cmux: cmux's socket is in `cmuxOnly` mode, which only accepts processes started inside cmux. Do not change any cmux settings.

## What mshr is, and the rule for this task

mshr (`msh`) is a task-graph runtime for AI agents: shell steps (`run` nodes) run in parallel in the background with a content-hash cache, and steps that need judgment (`agent` nodes) come back to you through `msh next` / `msh done`. It can also run interactive agent "members" in a terminal, through a terminal adapter (`tmux` is built in; `@mshr/term-cmux` is the one being finished here).

**Do this work through mshr itself, as a normal user would.** The goal is both to finish the adapter and to find out whether mshr is a good tool. Use the skill as your guide and do not read mshr's source to learn how to use it. If the skill is not enough, that is friction: log it.

```sh
cd ~/dev/mshr
git pull --no-rebase origin claude/project-thread-jb0mkj
export PATH=~/dev/mshr/bin:$PATH MSHR_GRAPH=cmux-adapter
pnpm install && pnpm build
cat skills/run-task-graph/SKILL.md      # read this first
msh status
cmux ping                     # must print PONG (or similar) from inside cmux
```

## Current graph state (`graphs/cmux-adapter.yaml`, named graph `cmux-adapter`)

The graph is already planned under the name `cmux-adapter` (keep using `MSHR_GRAPH=cmux-adapter` or `msh -g cmux-adapter`; do not plan it over the default graph from `mshr.yaml`). If `msh status` shows nothing, run `msh plan graphs/cmux-adapter.yaml -g cmux-adapter`.

| node | state | notes |
|---|---|---|
| install | done (cached) | |
| probe-cli | done (cached) | help text saved in `docs/cmux-probe/` |
| probe-json | **failed** | failed only because of the socket. Rerun it inside cmux: `msh rerun probe-json` |
| fix-adapter | done (agent) | adapter rewritten from the help text; live shapes not yet confirmed |
| build, typecheck, test | done | 57 tests pass, including `packages/term-cmux/src/index.test.ts` (fake cmux binary) |
| smoke | **failed** | `node scripts/cmux-smoke.mjs`; failed with the socket error. Rerun inside cmux |
| member-trial | blocked | agent node, needs smoke |

## cmux CLI facts (cmux 0.65.2, from `cmux --help` / `cmux <cmd> --help`)

- `cmux help <cmd>` prints the full help; `cmux <cmd> --help` is the per-command help. Raw output: `docs/cmux-probe/help.txt`, `docs/cmux-probe/per-command-help.txt`, plus cmux's own skill docs `docs/cmux-probe/cmux-skill.md` and `cmux-panes-surfaces.md`.
- Targets: UUID, short ref (`window:1`, `workspace:2`, `pane:3`, `surface:4`) or index. Output defaults to refs; `--id-format uuids|both` adds UUIDs.
- `new-split <left|right|up|down> [--workspace] [--surface] [--command <text>] [--focus true|false]`. No `--cwd` and no env flag. `--command` starts the normal interactive shell and types the text plus one Enter, and the shell stays alive after the command exits. (`new-surface` has `--working-directory`.)
- `send [--surface] [--paste] [--force] [--] <text>`: typing mode turns `\n` into Enter; `--paste` sends the text unchanged. It refuses to send if an agent prompt holds a draft or a dialog is open (unless `--force`).
- `send-key [--surface] <key>`, for example `enter`, `ctrl+c`.
- `read-screen [--surface] [--scrollback] [--lines n]`.
- `list-panels [--workspace]`: there is no `--json` on it in this version.
- `close-surface --surface <ref> [--force]`: `--force` closes even when a live process would be killed.
- `identify --json`, `capabilities`, `tree`, `socket-status --json` exist. `CMUX_WORKSPACE_ID` and `CMUX_SURFACE_ID` are set automatically in cmux terminals and are the defaults for `--workspace` and `--surface`.

## Adapter as it is now (`packages/term-cmux/src/index.ts`)

- spawn: `cmux new-split ${MSHR_CMUX_DIRECTION:-right} [--workspace $MSHR_CMUX_WORKSPACE] --command "cd <cwd> && env K=V ... <command>"`, and the id is the first `surface:N` ref in the output (or a UUID, as a fallback).
- send: `send --surface <t> --paste <text>`, then sleep 0.3, then `send-key --surface <t> enter`.
- read: `read-screen --surface <t> --lines <n>`. alive: `read-screen --surface <t> --lines 1` succeeds. close: `close-surface --surface <t> --force`.

## What is left

1. `msh rerun probe-json && msh wait`, then look at `docs/cmux-probe/new-split*.txt`, `list-panels*.txt`, `identify.json`, `close.txt`. Confirm:
   - the exact `new-split` output, and whether `parseSurface` finds the right surface (it must not pick the pane or workspace ref);
   - whether `--id-format both` should be used, and whether refs stay stable;
   - whether `read-screen` on a closed surface fails, so that `alive` is correct.
   Fix the adapter and its unit test if anything differs. Doing that is agent work: add an agent node with `msh add` (or rerun `fix-adapter` with `--note`), then let build, typecheck and test re-run.
2. `msh rerun smoke && msh wait`: it must print `SMOKE OK` (spawn bash, then `echo hello-$MSHR_SMOKE-mshr`, the screen contains `hello-1-mshr`, alive, close, not alive).
3. `member-trial` (agent node, via `msh next`). In `~/dev/mshr-cmux-trial`, make a tiny project: two source files plus tests (for example `src/slug.js` and `src/wrap.js`, with `node --test`), a `package.json` and an `mshr.yaml` containing two agent nodes for a `team` with a `role`, each followed by its own `run` test node. Then:
   ```sh
   cd ~/dev/mshr-cmux-trial && git init -q && git add -A && git commit -qm init
   msh plan && msh run
   msh members up --term cmux --team <team> --role <role> -n 1 \
     --agent 'claude --model claude-sonnet-5-5 "$(cat "$MSHR_BOOT_FILE")" --permission-mode acceptEdits --allowedTools "Bash(msh:*) Bash(node:*) Bash(npm:*)"'
   msh wait     # repeat until "all nodes finished"; msh org to watch
   msh members down
   ```
   The `--term cmux` adapter must resolve; if `@mshr/term-cmux` is not found from the trial folder, pass the adapter's built file path (`--term ~/dev/mshr/packages/term-cmux/dist/index.js`) and log that as friction. Before the first `members up`, tell the user that the new member may ask them to trust the folder in its cmux split, and that they need to answer it there.
4. Iterate with `msh rerun <id> --note "..."`, `msh add`, `msh patch` when things fail, as the skill says.

## Friction log and finishing

- Keep `docs/dogfood-cmux.md` (Korean is fine) updated as you go: every place mshr was confusing, slow, missing a feature, or where you fell back to doing things by hand, with the exact command. Items 1 to 9 are already there; continue the numbering.
- Commit (Conventional Commits in Korean, for example `fix(term-cmux): ...`) and push **only** to `claude/project-thread-jb0mkj` (`git push -u origin claude/project-thread-jb0mkj`). Do not commit `.mshr/` or the trial folder.
- Finish by adding a final report section to `docs/dogfood-cmux.md`: what cmux's CLI actually returns (exact outputs), what you changed in the adapter, the smoke result, the member-trial result (how many nodes finished, interventions needed), and a ranked list of the friction items. Commit and push it.
