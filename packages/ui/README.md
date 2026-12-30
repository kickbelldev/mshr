# @mshr/ui

The run map view of [mshr](https://github.com/kickbelldev/mshr): the graph, a time bar for each attempt, and node summaries and costs. The single HTML page from `msh map` and the MCP Apps view from `msh mcp` (Claude side panel, ChatGPT and Codex sidebar) are the same view. Most people use it through the `msh` command ([`@mshr/cli`](https://www.npmjs.com/package/@mshr/cli)).

A narrow panel opens on Overview, which lists failed, running, waiting and blocked steps first and folds the finished ones. A wide window opens on Graph. In Graph, finished and upcoming steps are one line, and the ones that are running, failed or waiting for you are larger. Branches that repeat the same shape become one table, and steps added during the run are marked `new`. Choosing a count above the graph or an entry in the Edits list highlights just those steps. Drag the background to move, and use Ctrl/⌘ + wheel to zoom. Timeline shows each attempt and how long it waited. Select a step to see its result: through Details in the bottom summary in a narrow window, or in the right panel in a wide one.

- `renderMapHtml(data, images?)`: a single HTML page holding the map data (`MapData` from `@mshr/core`) and the images its text refers to
- `mapImages(data)`: paths of the images on this computer that the map's text points to
- `mapViewHtml(version)`, `MAP_VIEW_URI`, `isMapViewUri(uri)`, `MAP_VIEW_MIME`: the MCP Apps view and its address
- `MAP_DATA_TOOL`, `MAP_IMAGE_TOOL`, `MapContent`, `MapResult`: the names and result shapes of the tools the view uses to get map data and images (the contract an MCP server has to meet)

The view is in English, Korean, Japanese, Chinese (Simplified and Traditional), Spanish, French, German and Brazilian Portuguese. It follows the language the app reports (`locale` in the MCP Apps host context), or the browser's language when the app reports none and in the page from `msh map`. Any other language gets English. The translations are in `words/`, keyed by the English text; `app/words.test.ts` finds missing ones.

The view's code is in `app/` (Preact). The build bundles the JS and CSS and inlines them in the HTML, so it opens without external files or a network.

MIT license.
