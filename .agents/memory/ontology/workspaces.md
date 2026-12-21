# Workspaces

Four folders a run can involve:

- **Project workspace** (`projectRoot`): the checkout that holds `.lumpcode/`.
- **Execution workspace** (`executionWorkspacePath`, CLI only): the git repo root Lumpcode runs in. Same folder as the project workspace in both modes.
- **Branch workspace** (`workspacePath` on core `AgentCommandFn` / `SetupWorkspaceFn`): where the agent runs and per-context git happens. Shared: the current checkout. On a worker: the LumpExecution's execution worktree, `.lumpcode/worktrees/<work branch>/`. There is no checkout / worktree strategy.
- **Discovery worktree**: a slot of the worker's discovery worktree pool, where branch discovery loads lumps (slot 0 the main worktree, slots 1 and up `.lumpcode/discovery/<index>/`; `ontology/worker.md`).

Rules: `domain/workspaces.md`, `domain/locks.md`.
