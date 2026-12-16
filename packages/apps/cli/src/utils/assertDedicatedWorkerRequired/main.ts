import { failure, success, type Failure, type Success } from '@lumpcode/core';

export type AssertDedicatedWorkerRequiredFailure = {
    code: 'sharedModeNoWorker';
    message: string;
};

/** The message a shared-mode `start`, `restart` or `dashboard` fails with. */
export function sharedModeNoWorkerMessage(command: 'start' | 'restart' | 'dashboard'): string {
    return `lumpcode ${command} needs a worker, and a worker runs only in mode: dedicated. Use a worker clone with mode: dedicated (another copy of the repo on this machine is enough), or lumpcode run on this repo.`;
}

/**
 * Shared-mode gate for `start`, `restart` and `dashboard` (code `sharedModeNoWorker`): a shared
 * checkout is the user's, so no worker moves it. `stop`, `worker-status` and `worker-log` stay open.
 */
export function assertDedicatedWorkerRequired(input: {
    mode: 'shared' | 'dedicated';
    command: 'start' | 'restart' | 'dashboard';
}): Success<void> | Failure<AssertDedicatedWorkerRequiredFailure> {
    if (input.mode === 'shared') {
        return failure<AssertDedicatedWorkerRequiredFailure>({ code: 'sharedModeNoWorker', message: sharedModeNoWorkerMessage(input.command) });
    }
    return success(undefined);
}
