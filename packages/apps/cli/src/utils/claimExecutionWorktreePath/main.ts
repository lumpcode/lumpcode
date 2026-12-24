import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import type { WorktreeLockReason } from '../../types/LumpExecution';
import type { ExecutionQueue } from '../executionQueue';
import { findExecutionWorktree, removeExecutionWorktree } from '../executionWorktree';
import { listProtectedFollowupWorktrees, protectingFollowupId } from '../followupWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { isOwnerProcessLive } from '../processStartId';

export type ClaimExecutionWorktreePathResult =
  | { status: 'free' }
  | { status: 'busy'; owner?: WorktreeLockReason; message: string };

/**
 * The only way to get an execution worktree path. Reads the owner without the git lock: no
 * worktree or an unlocked worktree is removed under the git lock (`onlyIfUnowned`), then free
 * (busy if locked meanwhile); locked with no parseable owner or by a live owner: busy; locked by
 * a dead owner: cleaned through `killExecutionLeftovers` (leftovers from the dead run's
 * `running/` file, or the worktree alone when its file is already in `done/`), then free (busy
 * if taken over meanwhile). A path, branch or owner a followup record holds is busy, even when
 * its owner is dead. Never call it holding the git lock.
 */
export async function claimExecutionWorktreePath(input: {
  projectRoot: string;
  worktreePath: string;
  queue: ExecutionQueue;
  gitLock: GitCommonDirLockContext;
  /** The worker folder whose `followups/` records protect worktrees; default from `gitLock`. */
  globalConfigFolderPath?: string;
  projectName?: string;
  logger?: Logger;
}): Promise<Success<ClaimExecutionWorktreePathResult> | Failure<string>> {
  const { projectRoot, worktreePath, queue, gitLock, logger } = input;
  const found = await findExecutionWorktree({ projectRoot, worktreePath });
  if (!found.success) return found;
  const worktree = found.data;

  const protectedSet = await listProtectedFollowupWorktrees({
    globalConfigFolderPath: input.globalConfigFolderPath ?? gitLock.globalConfigFolderPath,
    projectName: input.projectName ?? gitLock.projectName,
    ...(logger ? { logger } : {}),
  });
  const followupId = await protectingFollowupId({
    protectedSet,
    worktreePath,
    ...(worktree?.owner ? { lumpExecutionId: worktree.owner.lumpExecutionId } : {}),
    ...(worktree?.branch ? { branch: worktree.branch } : {}),
  });
  if (followupId !== undefined) {
    return success<ClaimExecutionWorktreePathResult>({
      status: 'busy',
      ...(worktree?.owner ? { owner: worktree.owner } : {}),
      message: `worktree busy: ${worktreePath} is held by followup ${followupId}`,
    });
  }

  if (worktree === undefined || !worktree.locked) {
    // A folder git does not list, or an unlocked leftover: nobody owns it.
    // Re-checked under the git lock: a worktree locked meanwhile belongs to someone.
    const removed = await removeExecutionWorktree({ projectRoot, worktreePath, gitLock, onlyIfUnowned: true });
    if (!removed.success) return failure(`cannot clean ${worktreePath}: ${removed.data}`);
    if (removed.data === 'otherOwner') {
      return success<ClaimExecutionWorktreePathResult>({ status: 'busy', message: `worktree busy: ${worktreePath} was locked by another process` });
    }
    if (worktree !== undefined) logger?.info(`removed unlocked worktree ${worktreePath}`);
    return success<ClaimExecutionWorktreePathResult>({ status: 'free' });
  }

  const owner = worktree.owner;
  if (owner === undefined) {
    return success<ClaimExecutionWorktreePathResult>({ status: 'busy', message: `worktree busy: ${worktreePath} is locked (${worktree.lockReason ?? 'no reason'})` });
  }
  if (await isOwnerProcessLive(owner)) {
    return success<ClaimExecutionWorktreePathResult>({ status: 'busy', owner, message: `worktree busy: ${worktreePath} is held by ${owner.lumpExecutionId} (pid ${owner.pid})` });
  }

  const running = await queue.list('running');
  const deadRun = running.find((entry) => entry.item.id === owner.lumpExecutionId);
  logger?.info(`cleaning ${worktreePath} left by ${owner.lumpExecutionId} (pid ${owner.pid} is dead)`);
  await killExecutionLeftovers({
    projectRoot,
    lumpExecutionId: owner.lumpExecutionId,
    leftovers: { worktreePath, calls: deadRun?.item.leftovers?.calls ?? [] },
    gitLock,
    ...(input.globalConfigFolderPath ? { globalConfigFolderPath: input.globalConfigFolderPath } : {}),
    ...(input.projectName ? { projectName: input.projectName } : {}),
    ...(logger ? { logger } : {}),
  });

  const after = await findExecutionWorktree({ projectRoot, worktreePath });
  if (!after.success) return after;
  if (after.data !== undefined) {
    const next = after.data.owner;
    return success<ClaimExecutionWorktreePathResult>({
      status: 'busy',
      ...(next ? { owner: next } : {}),
      message: `worktree busy: ${worktreePath} was taken over by ${next?.lumpExecutionId ?? 'another process'}`,
    });
  }
  return success<ClaimExecutionWorktreePathResult>({ status: 'free' });
}
