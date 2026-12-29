# @mshr/term-herdr

A terminal adapter that starts [mshr](https://github.com/kickbelldev/mshr) members in herdr (`hc` CLI) background terminals. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh members up --team app --role dev --term herdr
```

- Environment variable: `MSHR_HERDR_BIN` (path to the binary, default `hc`).
- The adapter touches only the terminals it created.
- `status()` passes the state reported by `hc get --json` (`working`, `idle`, `done`, `blocked`, `error`, `finished`) straight through as the msh session state.

MIT license.
