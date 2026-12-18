# Workspaces

Three folders a run can involve:

- **Project workspace** (`projectRoot`): the checkout that holds `.lumpcode/`.
- **Execution workspace** (`executionWorkspacePath`, CLI only): the git repo root Lumpcode runs in after pre-flight. Same folder as the project workspace in both modes.
- **Branch workspace** (`workspacePath` on core `CommandFn` / `SetupWorkspaceFn`): where the agent runs and per-context git happens. A worker (dedicated) runs in an execution worktree, `.lumpcode/worktrees/<branch>/`; shared runs in the current checkout.

Rules: `domain/workspaces.md`, `domain/locks.md`.
