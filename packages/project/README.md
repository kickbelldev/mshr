# @mshr/project

The project layer of [mshr](https://github.com/kickbelldev/mshr). [`@mshr/core`](https://www.npmjs.com/package/@mshr/core) runs one task graph to its end; this package keeps what outlives a graph. It ships with `@mshr/cli`, so you don't need to install it separately.

- Projects, each with several repositories and folders: `listProjects`, `saveProject`, `projectsOf`
- Works started from the desktop app, one graph each: `saveWork`, `readWork`, `listWorks`, `placesOf`
- The worktrees a work edits, and putting its result back: `makeTrees`, `applyTrees`, `branchTrees`
- The folder all agents of a project share, its notes, and the links between them: `openContext`, `searchContext`, `backlinksOf`, `renameFile`
- Where skills live and who sees them: `listSkills`, `findSkill`, `gather`, `saveDraft`

Importing this package also tells the core how to find a work's graph (`@<work id>`) and the skills a node names. It stores everything in `~/.local/state/mshr` (`MSHR_STATE_DIR` to change it) and writes nothing to your repositories unless you ask it to.

MIT license.
