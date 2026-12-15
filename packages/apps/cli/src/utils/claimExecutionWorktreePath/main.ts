import { failure, isProcessAlive, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { WorktreeLockReason } from '../../types/LumpExecution';
import type { ExecutionQueue } from '../executionQueue';
import { findExecutionWorktree, removeExecutionWorktree } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { readProcessStartId } from '../processStartId';

export type ClaimExecutionWorktreePathResult =
    | { status: 'free' }
    | { status: 'busy'; owner?: WorktreeLockReason; message: string };

/** Pid alive with the same start id; a start id that cannot be read counts as alive (never removes a live run). */
async function isOwnerAlive(owner: WorktreeLockReason): Promise<boolean> {
    if (!isProcessAlive(owner.pid, { onProbeError: 'alive' })) return false;
    const current = await readProcessStartId(owner.pid);
    return current === undefined || current === owner.startId;
}

/**
 * The only way to get an execution worktree path. Reads the owner without the git lock: no
 * worktree there: free; locked by a live owner: busy; locked by a dead owner, or unlocked:
 * cleaned through `killExecutionLeftovers` (leftovers from the dead run's `running/` file, or
 * the worktree alone when its file is already in `done/`), then free. Never call it holding the
 * git lock.
 */
export async function claimExecutionWorktreePath(input: {
    projectRoot: string;
    worktreePath: string;
    queue: ExecutionQueue;
    gitLock: GitCommonDirLockContext;
    logger?: Logger;
}): Promise<Success<ClaimExecutionWorktreePathResult> | Failure<string>> {
    const { projectRoot, worktreePath, queue, gitLock, logger } = input;
    const found = await findExecutionWorktree({ projectRoot, worktreePath });
    if (!found.success) return found;
    const worktree = found.data;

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
    if (await isOwnerAlive(owner)) {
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
