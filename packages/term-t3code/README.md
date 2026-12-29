# @mshr/term-t3code

An adapter that starts [mshr](https://github.com/kickbelldev/mshr) members as [T3 Code](https://github.com/pingdotgg/t3code) threads (experimental). Each member is one thread. It ships with `@mshr/cli`, so you don't need to install it separately.

```sh
msh members up --team app --role dev --term t3code
```

- A local T3 Code server (the desktop app or `t3 serve`) must be running.
- Environment variables: `MSHR_T3_BIN` (path to the binary, default `t3`), `MSHR_T3_PROVIDER`, `MSHR_T3_MODEL`, `MSHR_T3_BASE_DIR`.
- The t3 CLI has no command to close a thread, so `msh members down` can't close them. `spawn` registers the working folder with `t3 project add`, and nothing deletes the project or its threads afterwards.
- Agents started by the server don't receive msh's environment variables directly. Instead, the adapter's first message tells them to call `env MSHR_ROOT=... MSHR_GRAPH=... MSHR_MEMBER=... MSHR_SESSION=... <shim>/msh`.
- `status()` reports the msh session state from the thread state and `pendingRequestCount` in `thread show --json`.
- To have a lead inside T3 Code hand nodes to delegated T3 threads, use the connector [`@mshr/t3code`](https://www.npmjs.com/package/@mshr/t3code). The tables of provider ids and default models live only in that package.

MIT license.
