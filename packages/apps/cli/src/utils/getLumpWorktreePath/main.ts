import { LUMP_BRANCH_PREFIX } from '../../consts';
import { executionWorktreePath } from '../executionWorktree';

/**
 * Absolute path for a lump branch worktree under `.lumpcode/worktrees/`,
 * mirroring branch segments (e.g. `lump/foo/ctx` → `.../worktrees/lump/foo/ctx`).
 * Validates that `branchName` starts with `branchPrefix` (default `lump/`) before delegating to `executionWorktreePath`.
 */
export function lumpWorktreePath({
  executionWorkspacePath,
  branchName,
  branchPrefix = LUMP_BRANCH_PREFIX,
}: {
  executionWorkspacePath: string;
  branchName: string;
  branchPrefix?: string;
}): string {
  if (!branchName.startsWith(branchPrefix)) {
    throw new Error(`branchName must start with "${branchPrefix}", got: ${branchName}`);
  }
  return executionWorktreePath({ projectRoot: executionWorkspacePath, branch: branchName });
}
