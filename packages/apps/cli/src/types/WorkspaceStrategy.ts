/**
 * The `workspaceStrategy` a `postSetupWorkspace*` hook receives: always `'worktree'` on a worker
 * (each LumpExecution has its own execution worktree). The `local.json` key was removed in 0.12.0.
 */
export type WorkspaceStrategy = 'checkout' | 'worktree';
