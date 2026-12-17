import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { readWorkerState } from '../workerState';

export const WORKER_NOT_RUNNING_WARNING = 'Warning: the worker should run but does not: run `lumpcode start`.';

/**
 * The one-line warning (decision 1a) when `state.json` says `desired: running` and no
 * supervisor holds its lock; `undefined` otherwise (no `state.json`, `stopped`, a live holder,
 * an unreadable state). Nothing is launched: only `start` and `restart` launch the worker.
 */
export async function workerNotRunningWarning(input: { globalConfigFolderPath: string; projectName: string }): Promise<string | undefined> {
    const state = await readWorkerState(input);
    if (!state.success || state.data?.desired !== 'running') return undefined;
    const holders = await listLiveWorkerProcessLockHolders({ ...input, process: 'supervisor' });
    return holders.length === 0 ? WORKER_NOT_RUNNING_WARNING : undefined;
}
