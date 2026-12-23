import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { listExecutionWorktrees, removeExecutionWorktree } from '../executionWorktree';
import { isWorktreeProtectedByFollowup, listProtectedFollowupWorktrees } from '../followupWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { isOwnerProcessLive } from '../processStartId';

async function realPathOrSelf(target: string): Promise<string> {
  return fs.realpath(target).catch(() => path.resolve(target));
}

/**
 * Supervisor cleanup (decision 6a): lists worktrees with `git worktree list --porcelain`
 * (without the git lock) and removes the stale ones under `.lumpcode/worktrees/`: locked by a
 * dead owner (pid and start id of its `WorktreeLockReason`), or unlocked. Each goes through
 * `removeExecutionWorktree`, whose own git-lock section re-reads the worktree before removing it
 * and its `lump/…` branch (`expectedLumpExecutionId` for a dead owner, `onlyIfUnowned` for an
 * unlocked one), so it is never wrapped in a second git lock (not reentrant). A live owner, a
 * lock reason that does not parse, discovery slots and the main worktree are never touched, nor a
 * worktree a followup record holds (by LumpExecution id, path or branch). Run it after `killExecutionLeftovers` of
 * the dead executors, so no dead run's agent still writes in a removed folder.
 */
export async function removeStaleExecutionWorktrees(input: {
  projectRoot: string;
  gitLock: GitCommonDirLockContext;
  /** The worker folder whose `followups/` records protect worktrees; default from `gitLock`. */
  globalConfigFolderPath?: string;
  projectName?: string;
  logger?: Logger;
}): Promise<Success<string[]> | Failure<string>> {
  const { projectRoot, gitLock, logger } = input;
  const listed = await listExecutionWorktrees({ projectRoot });
  if (!listed.success) return listed;
  const root = `${await realPathOrSelf(path.join(projectRoot, '.lumpcode', 'worktrees'))}${path.sep}`;
  const removed: string[] = [];
  const errors: string[] = [];
  for (const worktree of listed.data) {
    if (!(await realPathOrSelf(worktree.path)).startsWith(root)) continue;
    let guard: { expectedLumpExecutionId: string } | { onlyIfUnowned: true };
    if (!worktree.locked) {
      guard = { onlyIfUnowned: true };
    } else if (worktree.owner === undefined) {
      continue;
    } else if (await isOwnerProcessLive(worktree.owner)) {
      continue;
    } else {
      guard = { expectedLumpExecutionId: worktree.owner.lumpExecutionId };
    }
    // Read once the owner is known dead: an executor writes its followup record before it exits.
    const protectedSet = await listProtectedFollowupWorktrees({
      globalConfigFolderPath: input.globalConfigFolderPath ?? gitLock.globalConfigFolderPath,
      projectName: input.projectName ?? gitLock.projectName,
      ...(logger ? { logger } : {}),
    });
    const held = await isWorktreeProtectedByFollowup({
      protectedSet,
      worktreePath: worktree.path,
      ...(worktree.owner ? { lumpExecutionId: worktree.owner.lumpExecutionId } : {}),
      ...(worktree.branch ? { branch: worktree.branch } : {}),
    });
    if (held) continue;
    const outcome = await removeExecutionWorktree({ projectRoot, worktreePath: worktree.path, gitLock, ...guard });
    if (!outcome.success) {
      errors.push(`${worktree.path}: ${outcome.data}`);
      continue;
    }
    if (outcome.data === 'removed') {
      removed.push(worktree.path);
      logger?.info(`removed stale execution worktree ${worktree.path}${'expectedLumpExecutionId' in guard ? ` (dead owner, ${guard.expectedLumpExecutionId})` : ' (unlocked)'}`);
    }
  }
  return errors.length > 0 ? failure(errors.join('; ')) : success(removed);
}
