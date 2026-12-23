# Domain

Rules about how Lumpcode behaves: engine, CLI, worker, recipes, and the lumps this repo runs.

| File | Holds |
| --- | --- |
| `branch-resolution.md` | Primary, discovery, and base branches; shared versus dedicated behavior. Canonical user doc: `packages/apps/cli/DOCS/start/run.md` |
| `commands-and-presets.md` | Agent command modules, shipped presets, preset options, TypeScript lump loading, prompt-file rules |
| `context-sourcing.md` | The one `contexts` field, lazy `files()`, the kit helpers `fromPathTemplate` / `matchFiles` |
| `distribution.md` | How the CLI is installed and packaged: npm, launcher, postinstall |
| `followup.md` | The lump's `followup`: when a host starts, its record, config load, relaunch, close sequence, input semantics. Canonical user doc: `packages/apps/cli/DOCS/author/followups.md` |
| `engine-lifecycle.md` | What `runLump` does per run and per context, failure reasons, history and transcripts, process spawning and killing |
| `locks.md` | The worker's locks and their order, path locks, the git-common-dir lock, the `workspaceFileLock` protocol (CLI only) |
| `project-config.md` | Project root, `project.json`, and per-machine `local.json` |
| `recipes.md` | Behavior of `@lumpcode/recipes`: recipe factories, kit helpers, backlog item fields |
| `repo-lumps.md` | The lumps this repo runs on itself (`.lumpcode/lumps/`) |
| `workspaces.md` | Execution and discovery worktrees, branch workspaces, the open-branch cap, and `clean` |
| `worker.md` | Worker lifecycle and drain, tick, planner, dispatcher, executor, orphans, cleanup, cancel, sessions, observation, the 0.11 migration (diagram: `worker.excalidraw`) |
