import { LUMP_BRANCH_PREFIX } from '../../consts';
import { executionWorktreePath } from '../executionWorktree';

/**
 * Absolute path for a lump branch worktree under `.lumpcode/worktrees/`,
 * mirroring branch segments (e.g. `lump/foo/ctx` → `.../worktrees/lump/foo/ctx`).
 * Validates that `branchName` starts with `LUMP_BRANCH_PREFIX` before delegating to `executionWorktreePath`.
 */
export function lumpWorktreePath({
  executionWorkspacePath,
  branchName,
}: {
  executionWorkspacePath: string;
  branchName: string;
}): string {
  if (!branchName.startsWith(LUMP_BRANCH_PREFIX)) {
    throw new Error(`branchName must start with "${LUMP_BRANCH_PREFIX}", got: ${branchName}`);
  }
  return executionWorktreePath({ projectRoot: executionWorkspacePath, branch: branchName });
}
