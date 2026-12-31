# Expanding work from upstream results

Example: fix failing tests without knowing in advance which ones fail. `tests` runs the suite and may fail (`optional`); `triage` reads its output and returns the list; each item gets its own fix and its own check.

```yaml
nodes:
  tests:
    run: npm test
    inputs: ["src/**", "test/**"]
    optional: true                 # failing is the expected case here
                                   # no fingerprint: exit here, or triage would not rerun when the failures change
  triage:
    agent: >-
      Read the failing tests in the output above and the files they touch.
      Group them by the one source file that has to change.
    model: fast
    needs: [tests]
    result:
      type: array
      items:
        type: object
        required: [file, tests, pattern]
        properties:
          file: { type: string, description: "source file to change, like src/x.js" }
          tests: { type: string, description: failing test names }
          pattern: { type: string, description: regex matching exactly those test names }
  fix-{file}:
    agent: "Make these tests pass by editing only {file}: {tests}"
    each: { from: triage }
  check-{file}:
    run: node --test --test-name-pattern {pattern} test/*.test.js   # only this item's tests
    needs: ["fix-{file}"]
    fixes: fix-{file}
    inputs: ["src/**", "test/**"]
    each: { from: triage }
  test-all: { run: npm test, needs: ["check-{file}"], inputs: ["src/**", "test/**"] }
```

Try one check command by hand before `msh run`: a broken check fails every item and wastes agent runs. Each check must test only its own item. The fixes run at the same time, so a full-suite check fails on the other items' unfinished work and sends its fix back for nothing. Have the list node return whatever the check needs to select the item (a test-name pattern, a file, a URL). Values are passed to `run` as single shell words, so `{pattern}` needs no quotes.

When the list comes from a command (files matching a pattern, items in a JSON file), make `triage` a `run` node that writes JSON to `"$MSHR_RESULT"` instead of an agent node.

Use a stable unique ASCII key for each dynamic item. Different paths or non-Latin names can produce the same normalized id. A collision stops expansion and names the conflicting positions. Use `{index}` if ordering is stable.

# Splitting a step in progress

Example: a worker is on `fix` when it turns out that verifying the fix needs a second repository installed. Adding `needs: [setup]` to `fix` would release its claim and start it over. Leave `fix` as it is, and move the part that has to wait into a new step:

```yaml
# ops.yaml
- op: add
  id: setup
  node: { title: Install the example app, run: npm ci --prefix ../example-app }
- op: add
  id: verify
  node:
    title: Verify the fix in the example app
    agent: Run the example app against the fix and report what changed.
    needs: [fix, setup]
- op: rewire                       # review used the verified result, so it now waits for verify
  id: review
  needs: [verify]
```

Run `msh patch ops.yaml --dry-run` and check that `release claims` does not list `fix`. After applying it, tell the worker where its step now ends: `msh tell fix "Finish the fix only. Verifying it in the example app is now a separate step."`

`rewire` replaces the whole `needs` list, so repeat the entries that still apply. Move every step that used the later part, and leave the ones that only need the first part on `fix`.
