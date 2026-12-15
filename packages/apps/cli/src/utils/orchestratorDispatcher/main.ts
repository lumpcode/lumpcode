import { isProcessAlive, type Logger } from '@lumpcode/core';

import type { ExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { spawnInternalEntry, type ExecutorEntryInput } from '../internalEntry';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { readProcessStartId } from '../processStartId';
import { workerLogFilePath } from '../workerPaths';

/** A started executor: its pid and a promise of its exit code. */
export type StartedExecutor = { pid: number; exited: Promise<number | null> };

/** Starts one executor for a LumpExecution id (default: a detached `executor` internal entry). */
export type ExecutorStarter = (input: { lumpExecutionId: string }) => StartedExecutor;

async function isLive(owner: ProcessOwner): Promise<boolean> {
    if (!isProcessAlive(owner.pid, { onProbeError: 'alive' })) return false;
    const startId = await readProcessStartId(owner.pid);
    return startId === undefined || startId === owner.startId;
}

/**
 * The worker's running LumpExecutions (decision 9): `running/` files with a `dueItemId` and a
 * live owner. A `lumpcode run` LumpExecution (no `dueItemId`) is not the worker's.
 */
export async function countWorkerRunningLumpExecutions(queue: ExecutionQueue): Promise<{ count: number; ids: Set<string> }> {
    const ids = new Set<string>();
    for (const { item, owner } of await queue.list('running')) {
        if (item.dueItemId === undefined || !owner) continue;
        if (await isLive(owner)) ids.add(item.id);
    }
    return { count: ids.size, ids };
}

function defaultStarter(input: { projectRoot: string; globalConfigFolderPath: string; projectName: string; verbose?: boolean; entryScript?: string }): ExecutorStarter {
    return ({ lumpExecutionId }) => {
        const entryInput: ExecutorEntryInput = {
            lumpExecutionId,
            projectRoot: input.projectRoot,
            globalConfigFolderPath: input.globalConfigFolderPath,
            ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
        };
        const child = spawnInternalEntry({
            entry: 'executor',
            input: entryInput,
            detached: true,
            cwd: input.projectRoot,
            logPath: workerLogFilePath(input),
            ...(input.entryScript ? { entryScript: input.entryScript } : {}),
        });
        const exited = new Promise<number | null>((resolve) => {
            child.once('exit', (code) => resolve(code));
            child.once('error', () => resolve(null));
        });
        return { pid: child.pid ?? -1, exited };
    };
}

export type DispatcherLoop = {
    wake(): void;
    stop(): Promise<void>;
};

/**
 * The dispatcher (decision 9), a loop of the orchestrator with no user code and no git: on each
 * wake (execution queue watch, an executor's exit, `wake()`) it recovers the execution queue's
 * orphans (`killExecutionLeftovers`, then `done/` as orphaned) and starts detached executors,
 * FIFO by creation, while the worker's running LumpExecutions plus executors started but not
 * yet claimed (in memory) are below `maxParallelRun`. Each executor claims its own file and
 * exits if the claim fails. Logs claimed, pid and exit code.
 */
export function runDispatcherLoop(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    executionQueue: ExecutionQueue;
    maxParallelRun: number;
    logger: Logger;
    verbose?: boolean;
    startExecutor?: ExecutorStarter;
    /** Default `killExecutionLeftovers` (injected in tests). */
    killLeftovers?: typeof killExecutionLeftovers;
    /** Detached executors re-run this CLI bundle (tests). */
    entryScript?: string;
}): DispatcherLoop {
    const { executionQueue: queue, logger } = input;
    const start = input.startExecutor ?? defaultStarter(input);
    const killLeftovers = input.killLeftovers ?? killExecutionLeftovers;
    const gitLock: GitCommonDirLockContext = {
        globalConfigFolderPath: input.globalConfigFolderPath,
        gitCwd: input.projectRoot,
        lumpName: '__orchestrator__',
        lockMode: 'wait',
        projectName: input.projectName,
        logger,
    };
    /** Started, not yet seen in running/ or done/. */
    const unclaimed = new Map<string, number>();
    const seenClaimed = new Set<string>();
    let stopped = false;
    let pending = true;
    let notify: () => void = () => undefined;
    const wake = () => {
        pending = true;
        notify();
    };

    async function pass(): Promise<void> {
        await queue.recoverOrphans(async (item) => {
            if (item.leftovers) await killLeftovers({ projectRoot: input.projectRoot, lumpExecutionId: item.id, leftovers: item.leftovers, gitLock, logger });
            logger.info(`LumpExecution ${item.id} orphaned: executor died`);
            return { result: { status: 'orphaned', finishedAt: new Date().toISOString(), message: 'orphaned: executor died' } };
        });
        // queued/ before running/: a claim between the two reads counts twice, never zero times.
        const queued = (await queue.list('queued')).map(({ item }) => item);
        const queuedIds = new Set(queued.map((item) => item.id));
        const running = await countWorkerRunningLumpExecutions(queue);
        for (const id of running.ids) {
            if (!seenClaimed.has(id)) {
                seenClaimed.add(id);
                logger.info(`LumpExecution ${id} claimed`);
            }
            unclaimed.delete(id);
        }
        // A started id gone from queued/ and not running is done (or cancelled): no longer counted.
        for (const id of unclaimed.keys()) if (!queuedIds.has(id) && !running.ids.has(id)) unclaimed.delete(id);
        let busy = running.count + unclaimed.size;
        const fifo = queued.filter((item) => !unclaimed.has(item.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        for (const item of fifo) {
            if (stopped || busy >= input.maxParallelRun) break;
            let started: StartedExecutor;
            try {
                started = start({ lumpExecutionId: item.id });
            } catch (error) {
                logger.error(`LumpExecution ${item.id}: executor did not start: ${error instanceof Error ? error.message : String(error)}`);
                break;
            }
            unclaimed.set(item.id, started.pid);
            busy++;
            logger.info(`LumpExecution ${item.id}: executor started (pid ${started.pid}, ${busy}/${input.maxParallelRun})`);
            void started.exited.then((code) => {
                unclaimed.delete(item.id);
                seenClaimed.delete(item.id);
                logger.info(`LumpExecution ${item.id}: executor pid ${started.pid} exited (code ${code})`);
                wake();
            });
        }
    }

    const unwatch = queue.watch(wake);
    const loop = (async () => {
        while (!stopped) {
            if (!pending) {
                await new Promise<void>((resolve) => (notify = resolve));
                notify = () => undefined;
                continue;
            }
            pending = false;
            try {
                await pass();
            } catch (error) {
                logger.error(`dispatch failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
                await new Promise((resolve) => setTimeout(resolve, 1_000));
            }
        }
    })();

    return {
        wake,
        async stop() {
            stopped = true;
            unwatch();
            notify();
            await loop;
        },
    };
}
