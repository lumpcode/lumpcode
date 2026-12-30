import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { listExecutionWorktrees } from '../executionWorktree';
import { listProtectedFollowupWorktrees } from '../followupWorktree';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { resolveBranchPrefixForProject } from '../resolveBranchPrefix';
import { runGitCommand } from '../runGitCommand';

/**
 * Supervisor cleanup, under the git lock and after `cleanDiscoverySlots` (so a
 * slot detached this pass frees its branch): deletes every local branch checked out in no
 * worktree that is under `branchPrefix` (left by a killed executor; default from
 * `resolveBranchPrefixForProject`) or whose upstream is gone. Never a branch without upstream
 * (other than a work branch), nor one checked out in any worktree (the main
 * worktree, a slot, an execution worktree), nor one a followup record names (its worktree may be
 * awaiting recreation). Returns the deleted branches.
 */
export async function pruneLocalBranches(input: {
  projectRoot: string;
  gitLock: GitCommonDirLockContext;
  /** The worker folder whose `followups/` records protect worktrees; default from `gitLock`. */
  globalConfigFolderPath?: string;
  projectName?: string;
  logger?: Logger;
  branchPrefix?: string;
}): Promise<Success<string[]> | Failure<string>> {
  const { projectRoot, logger } = input;
  const branchPrefix = input.branchPrefix ?? await resolveBranchPrefixForProject({ projectRoot });
  const { branches: followupBranches } = await listProtectedFollowupWorktrees({
    globalConfigFolderPath: input.globalConfigFolderPath ?? input.gitLock.globalConfigFolderPath,
    projectName: input.projectName ?? input.gitLock.projectName,
    ...(logger ? { logger } : {}),
  });
  return withGitCommonDirLock({
    lock: { ...input.gitLock, gitCwd: projectRoot },
    fn: async (): Promise<Success<string[]> | Failure<string>> => {
      const worktrees = await listExecutionWorktrees({ projectRoot });
      if (!worktrees.success) return worktrees;
      const checkedOut = new Set(worktrees.data.map((worktree) => worktree.branch).filter((branch): branch is string => branch !== undefined));
      const refs = await runGitCommand({ cwd: projectRoot, args: ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:track)', 'refs/heads'] });
      if (!refs.success) return refs;
      const deleted: string[] = [];
      const errors: string[] = [];
      for (const line of refs.data.split('\n').filter(Boolean)) {
        const [ref = '', upstream = '', track = ''] = line.split('\0');
        const branch = ref.replace(/^refs\/heads\//, '');
        if (!branch || checkedOut.has(branch) || followupBranches.has(branch)) continue;
        const gone = upstream !== '' && track.trim() === '[gone]';
        if (!branch.startsWith(branchPrefix) && !gone) continue;
        const removed = await runGitCommand({ cwd: projectRoot, args: ['branch', '-D', branch] });
        if (removed.success) deleted.push(branch);
        else errors.push(removed.data);
      }
      if (deleted.length > 0) logger?.info(`pruned local branches: ${deleted.join(', ')}`);
      return errors.length > 0 ? failure(errors.join('; ')) : success(deleted);
    },
  });
}
