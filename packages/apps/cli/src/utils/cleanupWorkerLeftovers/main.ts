import type { Logger } from '@lumpcode/core';

import { DISCOVERY_SCAN_LOCK_HOLDER } from '../../consts';
import { cleanDiscoverySlots } from '../cleanDiscoverySlots';
import { openExecutionQueue } from '../executionQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { isOwnerProcessLive } from '../processStartId';
import { pruneLocalBranches } from '../pruneLocalBranches';
import { removeMirrorRefsOfDeadOwners } from '../refreshRemoteTrackingRefs';
import { removeStaleExecutionWorktrees } from '../removeStaleExecutionWorktrees';
import { retainLumpcodeLogs } from '../retainLumpcodeLogs';
import { removeDeadWorkerLockFiles } from '../workerLocks';

export type CleanupStep =
    | 'executionLeftovers'
    | 'staleWorktrees'
    | 'mirrorRefs'
    | 'discoverySlots'
    | 'localBranches'
    | 'deadLockFiles'
    | 'retention';

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * One supervisor cleanup pass (decisions 5e, 6a, 10), in this order, each step logging and
 * going on after a failure:
 * 1. `killExecutionLeftovers` for every execution `running/` file whose owner is dead (the
 *    worker's executors and `lumpcode run`'s alike); the queue file is left to orphan recovery;
 * 2. stale execution worktrees; 3. dead owners' mirror refs; 4. discovery slots (detach a
 *    branch gone on the remote, remove slots at or above `poolSize`); 5. local branch pruning;
 * 6. dead holders' files under `locks/`, then `logRetention` trimming of `worker.log`,
 *    transcripts, history and both queues' `done/`.
 * So no worktree is removed while a dead run's agent still runs in it.
 */
export async function cleanupWorkerLeftovers(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    /** The pool size the supervisor computed when it launched the orchestrator. */
    poolSize: number;
    logRetentionMaxAgeDays?: number;
    /** false: skip `logRetention` this pass (the supervisor runs it once per `WORKER_RETENTION_INTERVAL_MS`). */
    retention?: boolean;
    logger: Logger;
    /** Tests: observe the order of the steps. */
    onStep?: (step: CleanupStep) => void;
}): Promise<void> {
    const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
    const gitLock: GitCommonDirLockContext = {
        globalConfigFolderPath,
        gitCwd: projectRoot,
        lumpName: DISCOVERY_SCAN_LOCK_HOLDER,
        lockMode: 'wait',
        projectName,
        logger,
    };
    const step = async (name: CleanupStep, run: () => Promise<{ success: boolean; data?: unknown } | void>) => {
        input.onStep?.(name);
        try {
            const result = await run();
            if (result && !result.success) logger.warn(`cleanup ${name}: ${String(result.data)}`);
        } catch (error) {
            logger.warn(`cleanup ${name} failed: ${message(error)}`);
        }
    };

    await step('executionLeftovers', async () => {
        const queue = openExecutionQueue({ globalConfigFolderPath, projectName });
        for (const { item, owner } of await queue.list('running')) {
            if (!owner || !item.leftovers || (await isOwnerProcessLive(owner))) continue;
            logger.info(`LumpExecution ${item.id}: its executor (pid ${owner.pid}) is dead, killing its leftovers`);
            await killExecutionLeftovers({ projectRoot, lumpExecutionId: item.id, leftovers: item.leftovers, gitLock, logger });
        }
    });
    await step('staleWorktrees', () => removeStaleExecutionWorktrees({ projectRoot, gitLock, logger }));
    await step('mirrorRefs', () => removeMirrorRefsOfDeadOwners({ projectRoot, gitLock }));
    await step('discoverySlots', () => cleanDiscoverySlots({ projectRoot, globalConfigFolderPath, projectName, poolSize: input.poolSize, gitLock, logger }));
    await step('localBranches', () => pruneLocalBranches({ projectRoot, gitLock, logger }));
    await step('deadLockFiles', async () => {
        await removeDeadWorkerLockFiles({ globalConfigFolderPath, projectName, logger });
    });
    if (input.retention === false) return;
    await step('retention', () =>
        retainLumpcodeLogs({
            projectRoot,
            projectName,
            globalConfigFolderPath,
            ...(input.logRetentionMaxAgeDays !== undefined ? { maxAgeDays: input.logRetentionMaxAgeDays } : {}),
            logger,
            worker: true,
        }),
    );
}
