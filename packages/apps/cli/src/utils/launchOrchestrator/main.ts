import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { spawnInternalEntry, type OrchestratorEntryInput } from '../internalEntry';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';

type WorkerInput = { globalConfigFolderPath: string; projectName: string };

/** The pid of the live holder of `locks/orchestrator/` (pid alive, same start id), if any. */
export async function readLiveOrchestratorPid(input: WorkerInput): Promise<number | undefined> {
    const [holder] = await listLiveWorkerProcessLockHolders({ ...input, process: 'orchestrator' });
    return holder?.pid;
}

/** A launched orchestrator: its pid and a promise of its exit (code, or the signal that ended it). */
export type LaunchedOrchestrator = { pid: number; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> };

/**
 * Launches the project's orchestrator (decision 9) for the supervisor: the `orchestrator`
 * internal entry, a child of the supervisor in its process group (not detached), output
 * appended to `worker.log`. It returns the child so the supervisor sees its exit (decision 1a).
 * The orchestrator reads `state.json` and `local.json` itself at its start.
 */
export function launchOrchestrator(input: WorkerInput & {
    /** The main worktree. */
    projectRoot: string;
    /** The CLI bundle to re-run (tests). */
    entryScript?: string;
}): Success<LaunchedOrchestrator> | Failure<string> {
    const { projectRoot, globalConfigFolderPath, projectName } = input;
    const entryInput: OrchestratorEntryInput = { projectRoot, globalConfigFolderPath };
    try {
        const child = spawnInternalEntry({
            entry: 'orchestrator',
            input: entryInput,
            cwd: projectRoot,
            logPath: workerLogFilePath({ globalConfigFolderPath, projectName }),
            ...(input.entryScript ? { entryScript: input.entryScript } : {}),
        });
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            child.once('exit', (code, signal) => resolve({ code, signal }));
            child.once('error', () => resolve({ code: null, signal: null }));
        });
        if (child.pid === undefined) return failure('The orchestrator process did not start.');
        return success({ pid: child.pid, exited });
    } catch (error) {
        return failure(`The orchestrator could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
}
