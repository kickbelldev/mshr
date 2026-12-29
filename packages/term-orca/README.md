# @mshr/term-orca

A terminal adapter that starts [mshr](https://github.com/kickbelldev/mshr) members in [Orca](https://orca.dev) terminals. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh members up --team app --role dev --term orca
```

- The Orca app must be running (`orca status --json`).
- Environment variables: `MSHR_ORCA_BIN` (path to the binary), `MSHR_ORCA_WORKTREE` (selector of the Orca worktree to open terminals in).

MIT license.
