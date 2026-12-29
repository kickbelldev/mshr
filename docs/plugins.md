# Desktop app plugins

English · [한국어](plugins.ko.md)

mshr ships the `plugin/` folder as a plugin for both Claude and Codex/ChatGPT, and `plugin-antigravity/` as the Antigravity plugin. Each contains everything it needs, so it works as soon as you install it. For the install commands, see the [README](../README.md#install). `msh setup` finds the apps on your computer and does the same for all of them at once.

| Contents | What it does | Used by |
| --- | --- | --- |
| `bin/msh`, `lib/msh.mjs` | msh, with packages/cli bundled into one file (needs only Node.js 24+). Claude Code puts `bin/` on PATH so it works right away. Claude and Codex/ChatGPT both start the MCP server with `bin/msh mcp` | All |
| `lib/THIRD-PARTY-NOTICES.txt` | Licenses of the open source packages and logos bundled into `lib/msh.mjs`. Generated from what is actually bundled | All |
| `skills/` | Instructions for running and delegating a graph (run-task-graph) and for inspecting an existing one (inspect-task-graph) | All |
| `agents/mshr-step.md` | Subagent definition generated from `plugin.agents()` in `@mshr/claude-code` (`--subagent mshr:mshr-step`) | Claude Code |
| `hooks/pane.tsx`, `hooks/{headline,latest,phase}.ts` | **The mshr panel**: shows the state of the graph's nodes beside the conversation. It opens when the agent calls msh, and refreshes every 2 seconds while something is running and every 10 seconds while waiting. `/mshr-pane` opens it again. To choose which graph to show, it doesn't parse shell commands; it follows the actual calls that msh records for each session (`msh last`). `hooks/latest.ts` is a copy of `packages/core/src/latest.ts` | Claude Code (desktop app, VS Code, wide terminals, mobile) |
| `msh mcp` (`mcpServers` in plugin.json for Claude, `.mcp.json` for Codex) | A thin local MCP server. It has the `msh` tool (any msh command), the `mshr_map` tool (opens the run map and returns the status as text) and `mshr_map_data` and `mshr_map_runs` (map data and the list of runs, called only by the view) | Apps without a shell, apps that render views |
| `.claude-plugin/plugin.json` | Claude manifest | Claude |
| `.codex-plugin/plugin.json` | Codex/ChatGPT manifest. Its empty `hooks` keeps Codex from reading `hooks/hooks.json`, which is for Claude (Codex warns that it does not know `modules`) | Codex, ChatGPT |

### Antigravity plugin (`plugin-antigravity/`)

Claude Code and Antigravity both read a plugin's `agents/*.md` as subagents, but the formats differ: Antigravity uses its own tool names in the `tools` allowlist and has `mainAgent` and `model: flash|pro`. In one folder, each app would read the other's definitions as broken agents, so the folders are separate. A connector names its folder in `ClientConnector.plugin.dir`, and the bundler creates `agents/` in each one.

| Contents | Source |
| --- | --- |
| `.antigravity-plugin/plugin.json` | A handwritten manifest (the bundler only updates version) |
| `mcp_config.json` | `node ${PLUGIN_ROOT}/lib/msh.mjs mcp` (with `command: "node"`, Antigravity uses its built-in Node) |
| `agents/mshr-step{,-fast,-deep}.md` | `plugin.agents()` in `@mshr/antigravity`, the same content as `msh connect antigravity`. If the lead passes one of these names to `--subagent`, that definition and its model are used as they are |
| `skills/` | The repository's two graph skills and their references |
| `lib/msh.mjs`, `bin/msh`, `assets/icon.png` | Copies from `plugin/` (`MIRRORED` in `scripts/plugin-agents.mjs`) |

To install it, run `agy plugin install ./plugin-antigravity`. You can check it first with `agy plugin validate ./plugin-antigravity --strict`. In the app, go to Customizations > Marketplace. `agy` 1.6.5 also installs directly from the address of the GitHub subfolder, as in the README. Don't give it the address of the whole repository: it then installs `plugin/`, which is for Claude, as well.

The marketplace files are at the root of the repository: `.claude-plugin/marketplace.json` for Claude and `.agents/plugins/marketplace.json` for Codex.

In Claude Code, Codex and Antigravity, `--subagent <type>` uses one kind of subagent for all the work. To choose by tier, give the names of agents available in the session: `--subagent fast=quick,deep=expert,default=regular`. A tier you leave out falls back to the default entry, then to a project or built-in agent. In T3 Code, `--provider <id>` chooses the instance for child threads.

## Where the views appear

- **Claude Code**: the plugin panel (`hooks/pane.tsx`) opens as a side panel. In a terminal it opens by itself at 144 columns or wider; in a narrower one, open it with `/mshr-pane`.
- **Claude desktop and web chat**: the MCP Apps view from `mshr_map` appears in the conversation. Its "Side panel" button moves it to the side panel (fullscreen mode).
- **ChatGPT**: the same view declares `entrypoints: [{ type: "global" }]` so that it appears as a sidebar app (Plugin Extensions). We have not yet confirmed that this works with a local stdio server.
- **Antigravity app (v2.34+)**: `mshr_map` declares two entrypoints in `_meta["com.google.antigravity/ui"].entrypoints`: `aux_pane`, a panel beside the conversation whose open tab is updated when the agent calls the tool again, and `global`, a full view under Plugins on the left. The Antigravity CLI and IDE have no view and use only the status text.
- **Codex app**: there are reports that MCP Apps rendering doesn't work in some versions (openai/codex#21019). Even when the view doesn't appear, `mshr_map` returns the status as text.
- **How map data gets to the view**: the MCP Apps bridge in ChatGPT and Codex drops `_meta` from the tool results it passes to a view. So `mshr_map` returns only the status text and what to show (project and graph), and the view gets the map data from `structuredContent.map` by calling the app-only tool `mshr_map_data` itself (`_meta.ui.visibility: ["app"]`, `openai/visibility: private`). Claude uses the same path, so that hosts don't differ. Both tools use the same test for whether there is a graph to show (msh exit code 2). If the view can't call the tool, it shows the reason and the status text from `mshr_map` instead.
- **View address**: ChatGPT and Codex cache a view's HTML by its address (`ui://…`), so they would show the old view even after you reinstall the plugin. The address therefore contains a hash of the view's code (`ui://mshr/map-<hash>.html`). `isMapViewUri` also accepts addresses with an older hash and the old address without one, `ui://mshr/map.html`, and returns the current view.

In the conversation the view is a short summary: progress, questions and approvals you can answer there, running and failed steps, and the final result. Pressing a step or the expand button moves it to the side panel and opens the map. In the side panel, or full screen, it has two screens: the list of runs in the projects where msh was used recently, with how each one ended, and the map of one run. When you open it yourself, as from a sidebar, it starts with the list. When an agent opens it for a project, it starts with that map. The view tells the two places apart by the `displayMode` the app reports (`inline` or `fullscreen`), which is documented for Claude and ChatGPT. The Antigravity docs don't say what it reports, and this hasn't been checked in that app.

The view appears in English, Korean, Japanese, Chinese (Simplified and Traditional), Spanish, French, German or Brazilian Portuguese. It follows the language the app reports (`locale` in the MCP Apps host context, or `window.openai.locale` in ChatGPT), and otherwise the browser's language. Any other language gets English. What agents wrote stays as they wrote it, and the plugin panel in Claude Code and the output in a terminal are in English.

Every msh command that succeeds, except read-only ones, records its project in `projects.json`. That file is in `$MSHR_STATE_DIR` if set, otherwise `$XDG_STATE_HOME/mshr`, otherwise `~/.local/state/mshr`. The view refreshes by calling `mshr_map_data` every 3 seconds while a node is running (`live`), and every 10 seconds while nodes are waiting or haven't run (`open`; every 5 seconds if there is no first project yet).

## Updating the plugins after a change

These are generated: `plugin/lib/msh.mjs`, `plugin/skills/`, `plugin/agents/`, `plugin/hooks/{headline,latest,phase}.ts`, the `version` in all three manifests, and `agents/`, `skills/`, `lib/`, `bin/` and `assets/` in `plugin-antigravity/`. After changing the CLI, a skill or a connector's subagents, run:

```sh
pnpm verify                   # build → bundle (plugin/lib/msh.mjs, plugin/skills/, plugin/agents/, hooks/{headline,latest,phase}.ts, version) → test
pnpm typecheck                # type check the packages and the UI app
claude plugin test plugin     # panel tests
claude plugin validate plugin
```

Through `plugin.test.ts`, `pnpm test` checks that the bundle is current (`--check`) and that the manifest versions, the skill copies, `plugin/agents/`, `hooks/{headline,latest,phase}.ts` and the MCP icon match their sources. `pnpm release` and `pnpm release:check` also start with `pnpm verify` (build → bundle → test), so even right after a version bump the tests run against a new bundle.

## What has and hasn't been tested

- Tested: loading the plugin into Claude Code with `--plugin-dir plugin`, where `msh` is on PATH, the MCP server connects and `mshr_map` responds. The panel hook loads, and the panel tests pass (four kinds of screen). In a mock host, the run map initializes, follows the theme and refreshes.
- Why there are two MCP configurations: Claude expands only `${CLAUDE_PLUGIN_ROOT}`, and logs the configuration as invalid if it contains `${PLUGIN_ROOT}`, which it doesn't know. Codex (0.172) doesn't expand `${CLAUDE_PLUGIN_ROOT}` and passes almost no environment variables to the MCP process (confirmed by starting it). So Claude uses `mcpServers` inside `.claude-plugin/plugin.json`, in which case it doesn't read `.mcp.json`. The `.mcp.json` for Codex starts `./bin/msh mcp` from `"cwd": "."`, the plugin folder. Codex (ChatGPT app 26.1120) didn't expand `${PLUGIN_ROOT}` in `.mcp.json` and appended it literally to cwd, so the server failed to start with ENOENT.
- Not yet tested: installing it in the actual Claude desktop, ChatGPT, Codex and Antigravity apps and seeing the view appear. We also haven't checked whether Antigravity's built-in Node is the version msh needs (24+). The Codex app finds sidebar apps by reading `_meta["openai/ui"].entrypoints` from the tool list of a running MCP server (seen in the app bundle, with no restriction to remote servers).
