import { isProcessAlive, killSystemdScope, type Logger, nodeErrnoCode } from '@lumpcode/core';

import type { ExecutorLeftovers } from '../../types/LumpExecution';
import { removeExecutionWorktree } from '../executionWorktree';
import { listProtectedFollowupWorktrees, protectingFollowupId } from '../followupWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { readProcessStartId } from '../processStartId';

/** True while any process is left in group `pgid`. */
function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return nodeErrnoCode(error) === 'EPERM';
  }
}

/**
 * Whether group `pgid` is still the call the executor recorded. A live leader must have the
 * recorded start id (a reused pid has another). A dead leader whose group still has processes
 * is the recorded group: a pid that is still some group's id is never handed out again.
 */
async function isRecordedGroup(call: { pgid: number; startId: string }): Promise<boolean> {
  if (isProcessAlive(call.pgid, { onProbeError: 'alive' })) {
    return (await readProcessStartId(call.pgid)) === call.startId;
  }
  return groupExists(call.pgid);
}

/**
 * SIGKILLs each tracked call of a dead process (executor or followup host): a process group whose
 * start id still matches, or a systemd scope. The only owner of that kill. Tolerates calls already
 * dead; never throws (failures are logged).
 */
export async function killTrackedCalls(input: {
  calls: ExecutorLeftovers['calls'];
  /** Prefix of the log lines (a LumpExecution or followup id). */
  label: string;
  logger?: Logger;
}): Promise<void> {
  const { label, logger } = input;
  for (const call of input.calls) {
    if ('scope' in call) {
      const killed = await killSystemdScope({ unitName: call.scope });
      if (!killed.success) logger?.warn(`${label}: ${killed.data}`);
      continue;
    }
    if (process.platform === 'win32' || !Number.isInteger(call.pgid) || call.pgid <= 1) continue;
    if (!(await isRecordedGroup(call))) continue;
    logger?.info(`${label}: killing process group ${call.pgid}`);
    try {
      process.kill(-call.pgid, 'SIGKILL');
    } catch (error) {
      if (nodeErrnoCode(error) !== 'ESRCH') logger?.warn(`${label}: kill of group ${call.pgid} failed: ${String(error)}`);
    }
  }
}

/**
 * Cleans up after a LumpExecution whose executor is dead: kills its calls (`killTrackedCalls`),
 * then removes its worktree (and local
 * `lump/…` branch) only if the lock reason still names that LumpExecution: the path belongs to
 * a branch and may already hold a new run, and only if no followup record holds it (a handed-over
 * worktree outlives its executor). Changes no queue file. Takes the git lock itself, so
 * never call it holding that lock. Resumable: tolerates calls already dead and a worktree
 * already removed or taken over. Best effort: failures are logged, never returned.
 */
export async function killExecutionLeftovers(input: {
  projectRoot: string;
  lumpExecutionId: string;
  leftovers: ExecutorLeftovers;
  gitLock: GitCommonDirLockContext;
  /** The worker folder whose `followups/` records protect worktrees; default from `gitLock`. */
  globalConfigFolderPath?: string;
  projectName?: string;
  logger?: Logger;
}): Promise<void> {
  const { projectRoot, lumpExecutionId, leftovers, gitLock, logger } = input;
  await killTrackedCalls({ calls: leftovers.calls, label: lumpExecutionId, ...(logger ? { logger } : {}) });

  const protectedSet = await listProtectedFollowupWorktrees({
    globalConfigFolderPath: input.globalConfigFolderPath ?? gitLock.globalConfigFolderPath,
    projectName: input.projectName ?? gitLock.projectName,
    ...(logger ? { logger } : {}),
  });
  const followupId = await protectingFollowupId({ protectedSet, lumpExecutionId, worktreePath: leftovers.worktreePath });
  if (followupId !== undefined) {
    logger?.info(`${lumpExecutionId}: worktree ${leftovers.worktreePath} kept, held by followup ${followupId}`);
    return;
  }
  const removed = await removeExecutionWorktree({
    projectRoot,
    worktreePath: leftovers.worktreePath,
    gitLock,
    expectedLumpExecutionId: lumpExecutionId,
  });
  if (!removed.success) {
    logger?.warn(`${lumpExecutionId}: worktree ${leftovers.worktreePath} not removed: ${removed.data}`);
  } else if (removed.data === 'removed') {
    logger?.info(`${lumpExecutionId}: removed worktree ${leftovers.worktreePath}`);
  }
}
