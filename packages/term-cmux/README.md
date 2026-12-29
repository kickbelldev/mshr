# @mshr/term-cmux

A terminal adapter that starts [mshr](https://github.com/kickbelldev/mshr) members in [cmux](https://cmux.com) splits (macOS, experimental). It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh members up --team app --role dev --term cmux
```

- Run msh and the lead agent in a terminal inside cmux. With its default setting (`cmuxOnly`), cmux accepts control only from processes started inside it. To connect from outside, set the cmux socket mode to `password` and set `CMUX_SOCKET_PASSWORD`.
- Environment variables: `MSHR_CMUX_BIN` (path to the binary), `MSHR_CMUX_WORKSPACE` (workspace to create splits in), `MSHR_CMUX_DIRECTION` (`left|right|up|down`, default `right`).

MIT license.
