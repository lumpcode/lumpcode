# Workspaces

Four folders a run can involve:

- **Project workspace** (`projectRoot` / `workflowProjectRoot`): the main checkout holding `.lumpcode/`. Note: in dedicated execution/discovery, `RunLumpInput.projectRoot` is the worktree the config/contexts load from, while `RunLumpInput.workflowProjectRoot` preserves the main worktree for `WorkflowInput.projectRoot`, history, and transcripts.
- **Execution workspace** (`executionWorkspacePath`, CLI only): the git repo root passed to `jsConfigToRunLumpInput` / `PostSetupWorkspaceFnInput` — the current checkout in shared mode and `lump-plan`, the execution worktree in `runExecutor`, and the discovery slot in `discoverBranch`. (`getExecutionWorkspacePath` itself returns `sourceProjectRoot` in both modes.)
- **Branch workspace** (`workspacePath` on `WorkflowInput` / `AgentCommandFn` / `SetupWorkspaceFn`): where the agent runs and per-context git executes — the current checkout in shared mode, or `.lumpcode/worktrees/<work branch>/` in dedicated mode.
- **Discovery worktree**: a slot of the worker's discovery pool where branch discovery loads lumps (slot `0` = main worktree, slots `1+` = `.lumpcode/discovery/<index>/`).

Rules: `domain/workspaces.md`, `domain/locks.md`.
