import type { BranchName, ProjectRoot, WorkspacePath } from './Tagged';

/**
 * Locked git surface shared by `workflow` (`Git<never>`) and `followup` (`Git<FollowupContext>`).
 * `C` is input-only, so any `Git<C>` is assignable to `Git` and kit helpers can take `git: Git`.
 */
export interface Git<C = never> {
  /** Refreshes `refs/remotes/origin/*` (or only `refs` when given) without holding the git lock during network I/O. */
  fetch(refs?: string[]): Promise<void>;
  /** Stages all changes (`git add -A`) and commits when the staged diff is non-empty. */
  commit(input: { message: string; context?: C }): Promise<{ committed: boolean }>;
  /** Pushes `HEAD` to `origin` on `to` (defaults to the pushed branch in followup; required in workflow). */
  push(input?: { to?: string; force?: boolean }): Promise<void>;
}

/** Passed to `RunLumpInput.createGit` once per context workflow. */
export interface CreateGitInput {
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  /** The run's work branch (`lump/<lump>/<suffix>`), refused by `workflow` pushes. */
  workBranch: BranchName;
}
