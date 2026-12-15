import { listLiveStepIsolation, onLiveStepIsolationChange, type LiveStepIsolation, type Logger } from '@lumpcode/core';

import type { ExecutorLeftovers, LumpExecution, LumpExecutionFile } from '../../types/LumpExecution';
import type { ExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import { readProcessStartId } from '../processStartId';

export type ExecutorLeftoversTracker = {
    /** Resolves once every change so far is written. */
    flush: () => Promise<void>;
    /** Stops listening; changes not yet written are dropped. */
    dispose: () => void;
};

/**
 * Keeps the executor's `running/` file's `leftovers` equal to its live agent and `shell` calls:
 * subscribes to core's step isolation feed, maps process groups to `{ pgid, startId }` and
 * systemd scopes to `{ scope }`, and rewrites the whole file through `FileQueue.update`, one
 * write at a time from one in-process chain, so the last write is the last state. The executor
 * is the file's only writer; nothing reads it back to modify it.
 */
export function trackExecutorLeftovers(input: {
    queue: Pick<ExecutionQueue, 'update'>;
    lumpExecution: LumpExecution;
    owner: ProcessOwner;
    worktreePath: string;
    logger?: Logger;
}): ExecutorLeftoversTracker {
    const { queue, lumpExecution, owner, worktreePath, logger } = input;
    const startIds = new Map<number, Promise<string | undefined>>();
    let disposed = false;
    let chain: Promise<void> = Promise.resolve();

    const startIdOf = (pgid: number) => {
        let known = startIds.get(pgid);
        if (!known) {
            known = readProcessStartId(pgid);
            startIds.set(pgid, known);
        }
        return known;
    };

    const write = (live: LiveStepIsolation) => {
        // Start id reads begin now, while the calls are alive.
        const groups = live.processGroups.map((pgid) => ({ pgid, startId: startIdOf(pgid) }));
        chain = chain.then(async () => {
            if (disposed) return;
            const calls: ExecutorLeftovers['calls'] = [];
            for (const group of groups) {
                const startId = await group.startId;
                if (startId !== undefined) calls.push({ pgid: group.pgid, startId });
            }
            for (const scope of live.systemdScopes) calls.push({ scope });
            const file: LumpExecutionFile = { ...lumpExecution, leftovers: { worktreePath, calls } };
            try {
                await queue.update(lumpExecution.id, owner, file);
            } catch (error) {
                logger?.warn(`leftovers not written: ${error instanceof Error ? error.message : String(error)}`);
            }
        });
    };

    const stop = onLiveStepIsolationChange(write);
    write(listLiveStepIsolation());

    return {
        flush: () => chain,
        dispose: () => {
            disposed = true;
            stop();
        },
    };
}
