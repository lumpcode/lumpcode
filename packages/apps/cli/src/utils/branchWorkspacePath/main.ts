import * as path from 'node:path';

import type { Mode } from '../../types/Mode';
import { executionWorktreePath } from '../executionWorktree';

/**
 * Absolute path of the branch workspace for a lump run.
 * Shared stays on the execution checkout. Dedicated is the execution worktree,
 * `.lumpcode/worktrees/<lump/…>`.
 */
export function branchWorkspacePath({
  executionWorkspacePath,
  branchName,
  mode,
}: {
  executionWorkspacePath: string;
  branchName: string;
  mode?: Mode;
}): string {
  const resolvedExecution = path.resolve(executionWorkspacePath);
  if (mode === 'shared') {
    return resolvedExecution;
  }
  return executionWorktreePath({ projectRoot: resolvedExecution, branch: branchName });
}
