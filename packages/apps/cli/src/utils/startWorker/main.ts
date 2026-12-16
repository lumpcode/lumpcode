import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import { WORKER_START_LOCK_WAIT_MS } from '../../consts';
import { assertMinimumGitVersion } from '../assertMinimumGitVersion';
import { CLI_VERSION } from '../cliVersion';
import { spawnInternalEntry, type SupervisorEntryInput } from '../internalEntry';
import { legacyProcessLabel, listLegacyDaemonProcesses, removeStaleLegacyDaemonFiles } from '../legacyDaemonProcesses';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';
import { writeWorkerState } from '../workerState';

export type StartWorkerOutput = { status: 'started' | 'alreadyRunning'; pid: number };

async function waitForSupervisor(input: { globalConfigFolderPath: string; projectName: string; waitMs: number }): Promise<number | undefined> {
    const deadline = Date.now() + input.waitMs;
    for (;;) {
        const [holder] = await listLiveWorkerProcessLockHolders({ ...input, process: 'supervisor' });
        if (holder) return holder.pid;
        if (Date.now() >= deadline) return undefined;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

/**
 * The only way the worker is launched (decisions 1a, 14), by `start`, `restart` and an accepted
 * `setup`: checks git (2.33), refuses while a 0.11 daemon or supervisor is alive (naming
 * `lumpcode stop`) and removes dead 0.11 files, writes `state.json` (`desired: running`), then
 * launches the supervisor detached (the `supervisor` internal entry, output appended to
 * `worker.log`) unless one already holds its lock ("already running": the new `desired` cancels
 * a drain). It reports `started` only once a supervisor holds its lock: two supervisors started
 * together may both exit (1a), so with no holder after `WORKER_START_LOCK_WAIT_MS` it launches
 * one more, and fails naming `worker.log` when that one does not hold it either.
 */
export async function startWorker(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    /** Stored only when given: without it, `local.json` applies. */
    maxParallelRun?: number;
    verbose?: boolean;
    logger?: Logger;
    /** Tests: the script `spawnInternalEntry` runs (default the CLI bundle), the lock wait, the env (a stubbed git). */
    entryScript?: string;
    lockWaitMs?: number;
    env?: NodeJS.ProcessEnv;
}): Promise<Success<StartWorkerOutput> | Failure<string>> {
    const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
    const worker = { globalConfigFolderPath, projectName };

    const git = await assertMinimumGitVersion(input.env ? { env: input.env } : {});
    if (!git.success) return git;

    const live = (await listLegacyDaemonProcesses(worker)).filter((legacy) => legacy.pid !== undefined);
    if (live.length > 0) {
        return failure(
            `Lumpcode 0.11 processes still run for "${projectName}": ${live.map(legacyProcessLabel).join(', ')}. Run \`lumpcode stop\` first, then \`lumpcode start\`.`,
        );
    }
    await removeStaleLegacyDaemonFiles({ ...worker, ...(logger ? { logger } : {}) });

    await writeWorkerState({
        ...worker,
        state: {
            version: 1,
            desired: 'running',
            projectRoot,
            ...(input.maxParallelRun !== undefined ? { maxParallelRun: input.maxParallelRun } : {}),
            ...(input.verbose ? { verbose: true } : {}),
            startedAt: new Date().toISOString(),
            cliVersion: CLI_VERSION,
        },
    });

    const [running] = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
    if (running) return success<StartWorkerOutput>({ status: 'alreadyRunning', pid: running.pid });

    const launch = () => {
        const entryInput: SupervisorEntryInput = { projectRoot, globalConfigFolderPath };
        const child = spawnInternalEntry({
            entry: 'supervisor',
            input: entryInput,
            detached: true,
            cwd: projectRoot,
            logPath: workerLogFilePath(worker),
            ...(input.entryScript ? { entryScript: input.entryScript } : {}),
            ...(input.env ? { env: input.env } : {}),
        });
        child.on('error', () => undefined);
        logger?.verbose(`launched the supervisor (pid ${child.pid})`);
    };
    const waitMs = input.lockWaitMs ?? WORKER_START_LOCK_WAIT_MS;
    try {
        launch();
        let pid = await waitForSupervisor({ ...worker, waitMs });
        if (pid === undefined) {
            logger?.warn('no supervisor holds its lock after the launch: launching one more');
            launch();
            pid = await waitForSupervisor({ ...worker, waitMs });
        }
        if (pid === undefined) {
            return failure(`The worker's supervisor did not start for "${projectName}": see ${workerLogFilePath(worker)}.`);
        }
        return success<StartWorkerOutput>({ status: 'started', pid });
    } catch (error) {
        return failure(`The worker's supervisor could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
}
