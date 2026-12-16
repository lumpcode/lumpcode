import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import { spawnInternalEntry, type OrchestratorEntryInput } from '../internalEntry';
import { pollUntil } from '../pollUntil';
import { runOrchestrator, type RunOrchestratorInput } from '../runOrchestrator';
import { readLiveWorkerLockPid } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';

export type LaunchOrchestratorOutput =
    | { status: 'started'; pid: number }
    | { status: 'alreadyRunning'; pid: number }
    /** `foreground`: the orchestrator ran in this process and stopped. */
    | { status: 'stopped' };

type WorkerInput = { globalConfigFolderPath: string; projectName: string };

/** The pid of the live holder of `locks/orchestrator/` (pid alive, same start id), if any. */
export function readLiveOrchestratorPid(input: WorkerInput): Promise<number | undefined> {
    return readLiveWorkerLockPid({ ...input, name: 'orchestrator' });
}

/**
 * Interim stop until the supervisor ticket: SIGTERMs the live orchestrator and waits for it to
 * release its process lock. Running executors are detached and go on.
 */
export async function stopOrchestrator(input: WorkerInput & { waitMs: number; logger?: Logger }): Promise<
    { status: 'notRunning' } | { status: 'stopped' | 'timeout'; pid: number }
> {
    const pid = await readLiveOrchestratorPid(input);
    if (pid === undefined) return { status: 'notRunning' };
    try {
        process.kill(pid, 'SIGTERM');
    } catch {
        return { status: 'stopped', pid };
    }
    input.logger?.verbose(`sent SIGTERM to the orchestrator (pid ${pid})`);
    const gone = await pollUntil({
        timeoutMs: input.waitMs,
        intervalMs: 100,
        poll: async () => ((await readLiveOrchestratorPid(input)) === undefined ? true : undefined),
    });
    return { status: gone ? 'stopped' : 'timeout', pid };
}

/**
 * Starts the project's orchestrator (decision 9): detached through the internal entry
 * (`LUMPCODE_INTERNAL_ENTRY=orchestrator`, output appended to `worker.log`), or in this process
 * with `foreground` until SIGINT / SIGTERM. A live holder of the orchestrator process lock
 * makes it a no-op that names that pid. `start`, `restart` and `setup` call it; the supervisor
 * ticket reuses it.
 */
export async function launchOrchestrator(input: WorkerInput & {
    /** The main worktree. */
    projectRoot: string;
    /** Foreground: also receives the orchestrator's lines (the terminal). */
    logger: Logger;
    foreground?: boolean;
    verbose?: boolean;
    /** `start --maxParallelRun`: overrides `local.json`. */
    maxParallelRun?: number;
    /** Foreground: resolves when the orchestrator should stop (tests); default SIGINT / SIGTERM. */
    waitForShutdownOverride?: () => Promise<void>;
    /** Detached: the CLI bundle to re-run (tests). */
    entryScript?: string;
    /** Foreground: injections forwarded to `runOrchestrator` (tests). */
    orchestratorOverrides?: Partial<RunOrchestratorInput>;
}): Promise<Success<LaunchOrchestratorOutput> | Failure<string>> {
    const { projectRoot, globalConfigFolderPath, projectName } = input;
    const live = await readLiveOrchestratorPid(input);
    if (live !== undefined) {
        return success({ status: 'alreadyRunning' as const, pid: live });
    }

    if (input.foreground) {
        const controller = new AbortController();
        const stop = () => controller.abort();
        let removeSignals = () => undefined as void;
        if (input.waitForShutdownOverride) {
            void input.waitForShutdownOverride().then(stop);
        } else {
            process.on('SIGINT', stop);
            process.on('SIGTERM', stop);
            removeSignals = () => {
                process.off('SIGINT', stop);
                process.off('SIGTERM', stop);
            };
        }
        try {
            const ran = await runOrchestrator({
                projectRoot,
                globalConfigFolderPath,
                signal: controller.signal,
                logger: input.logger,
                ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
                ...(input.maxParallelRun !== undefined ? { maxParallelRun: input.maxParallelRun } : {}),
                ...input.orchestratorOverrides,
            });
            if (!ran.success) return ran;
            return success({ status: 'stopped' as const });
        } finally {
            removeSignals();
        }
    }

    const entryInput: OrchestratorEntryInput = {
        projectRoot,
        globalConfigFolderPath,
        ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
        ...(input.maxParallelRun !== undefined ? { maxParallelRun: input.maxParallelRun } : {}),
    };
    try {
        const child = spawnInternalEntry({
            entry: 'orchestrator',
            input: entryInput,
            detached: true,
            cwd: projectRoot,
            logPath: workerLogFilePath({ globalConfigFolderPath, projectName }),
            ...(input.entryScript ? { entryScript: input.entryScript } : {}),
        });
        if (child.pid === undefined) return failure('The orchestrator process did not start.');
        return success({ status: 'started' as const, pid: child.pid });
    } catch (error) {
        return failure(`The orchestrator could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
}
