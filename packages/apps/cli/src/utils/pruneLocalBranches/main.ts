import { execFile } from 'node:child_process';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import { listExecutionWorktrees } from '../executionWorktree';
import { listProtectedFollowupWorktrees } from '../followupWorktree';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
    });
  });
}

/**
 * Supervisor cleanup (decision 6a), under the git lock and after `cleanDiscoverySlots` (so a
 * slot detached this pass frees its branch): deletes every local branch checked out in no
 * worktree that is `lump/*` (left by a killed executor) or whose upstream is gone. Never a
 * branch without upstream (other than `lump/*`), nor one checked out in any worktree (the main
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
}): Promise<Success<string[]> | Failure<string>> {
  const { projectRoot, logger } = input;
  const { branches: followupBranches } = await listProtectedFollowupWorktrees({
    globalConfigFolderPath: input.globalConfigFolderPath ?? input.gitLock.globalConfigFolderPath,
    projectName: input.projectName ?? input.gitLock.projectName,
    ...(logger ? { logger } : {}),
  });
  const locked = await withGitCommonDirLock({
    lock: { ...input.gitLock, gitCwd: projectRoot },
    fn: async (): Promise<Success<string[]> | Failure<string>> => {
      const worktrees = await listExecutionWorktrees({ projectRoot });
      if (!worktrees.success) return worktrees;
      const checkedOut = new Set(worktrees.data.map((worktree) => worktree.branch).filter((branch): branch is string => branch !== undefined));
      const refs = await runGit(projectRoot, ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:track)', 'refs/heads']);
      if (!refs.success) return refs;
      const deleted: string[] = [];
      const errors: string[] = [];
      for (const line of refs.data.split('\n').filter(Boolean)) {
        const [ref = '', upstream = '', track = ''] = line.split('\0');
        const branch = ref.replace(/^refs\/heads\//, '');
        if (!branch || checkedOut.has(branch) || followupBranches.has(branch)) continue;
        const gone = upstream !== '' && track.trim() === '[gone]';
        if (!branch.startsWith(LUMP_BRANCH_PREFIX) && !gone) continue;
        const removed = await runGit(projectRoot, ['branch', '-D', branch]);
        if (removed.success) deleted.push(branch);
        else errors.push(removed.data);
      }
      if (deleted.length > 0) logger?.info(`pruned local branches: ${deleted.join(', ')}`);
      return errors.length > 0 ? failure(errors.join('; ')) : success(deleted);
    },
  });
  if (!locked.success) return failure(typeof locked.data === 'string' ? locked.data : locked.data.message);
  return locked.data;
}
