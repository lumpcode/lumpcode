import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Failure, Logger, Success } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { workerLocksDirPath } from '../workerPaths';
import {
    acquireWorkspaceFileLock,
    removeWorkspaceFileLocksHeldByDeadPid,
    type ReleaseWorkspaceFileLockFn,
    type WorkspaceFileBusyError,
    type WorkspaceFileLockSpec,
    type WorkspaceLockMode,
} from '../workspaceFileLock';

/** The worker's long-lived processes; the dispatcher is a loop of the orchestrator. */
export type LongLivedProcess = 'supervisor' | 'orchestrator';

/** Content of a worker lock file, for display only: liveness is read from the file name. */
export type LockFileContent = {
    version: 1;
    startedAt: string;
    cliVersion: string;
    lumpRunId?: string;
};

type WorkerLockInput = {
    globalConfigFolderPath: string;
    projectName: string;
    logger?: Logger;
};

type WaitableLockInput = WorkerLockInput & {
    /** Default `wait`. */
    mode?: WorkspaceLockMode;
    waitTimeoutMs?: number;
    waitLogIntervalMs?: number;
    lumpRunId?: string;
};

function workerLockSpec<const C extends string>(input: {
    locksDirPath: string;
    busyCode: C;
    label: string;
}) {
    return {
        locksSubdirName: path.basename(input.locksDirPath),
        locksDirPath: input.locksDirPath,
        busyCode: input.busyCode,
        workspacePathField: 'locksDirPath',
        workspaceLabel: input.label,
        waitLogNoun: input.label.toLowerCase(),
        staleLogNoun: `${input.label.toLowerCase()} lock`,
    } as const satisfies WorkspaceFileLockSpec;
}

type WorkerLockSpec<C extends string> = ReturnType<typeof workerLockSpec<C>>;

export type WorkerLockBusyError<C extends string> = WorkspaceFileBusyError<WorkerLockSpec<C>>;

export type AcquireWorkerLockResult<C extends string> =
    | Success<ReleaseWorkspaceFileLockFn>
    | Failure<WorkerLockBusyError<C>>;

function lockFileContent(lumpRunId: string | undefined): LockFileContent {
    return {
        version: 1,
        startedAt: new Date().toISOString(),
        cliVersion: CLI_VERSION,
        ...(lumpRunId !== undefined ? { lumpRunId } : {}),
    };
}

function acquireWorkerLock<C extends string>(input: WaitableLockInput & { spec: WorkerLockSpec<C> }) {
    return acquireWorkspaceFileLock({
        spec: input.spec,
        globalConfigFolderPath: input.globalConfigFolderPath,
        mode: input.mode ?? 'wait',
        payload: lockFileContent(input.lumpRunId),
        logger: input.logger,
        waitTimeoutMs: input.waitTimeoutMs,
        waitLogIntervalMs: input.waitLogIntervalMs,
    }) as Promise<AcquireWorkerLockResult<C>>;
}

/**
 * `locks/<process>/`: one copy of each long-lived process. Fail mode: a second copy gets busy
 * (and exits) only after the module's re-checks still show another live file.
 */
export function acquireWorkerProcessLock(input: WorkerLockInput & { process: LongLivedProcess }) {
    const locksDirPath = workerLocksDirPath({ ...input, name: input.process });
    const spec = workerLockSpec({ locksDirPath, busyCode: 'workerProcessBusy', label: `Worker ${input.process}` });
    return acquireWorkerLock({ ...input, spec, mode: 'fail' });
}

/** `locks/planner/`: the reserving part of the orchestrator's planner and of `lumpcode run`. */
export function acquirePlannerLock(input: WaitableLockInput) {
    const locksDirPath = workerLocksDirPath({ ...input, name: 'planner' });
    const spec = workerLockSpec({ locksDirPath, busyCode: 'plannerBusy', label: 'Planner' });
    return acquireWorkerLock({ ...input, spec });
}

/** `locks/discovery/<slot>/`: one exclusive lock per discovery pool slot (slot 0 = the main worktree). */
export async function acquireDiscoverySlotLock(input: WaitableLockInput & { slot: number }) {
    if (!Number.isInteger(input.slot) || input.slot < 0) {
        throw new Error(`acquireDiscoverySlotLock: invalid slot ${input.slot}`);
    }
    const locksDirPath = workerLocksDirPath({ ...input, name: `discovery/${input.slot}` });
    const spec = workerLockSpec({ locksDirPath, busyCode: 'discoverySlotBusy', label: `Discovery slot ${input.slot}` });
    return acquireWorkerLock({ ...input, spec });
}

/**
 * Deletes every worker lock file owned by `pid` once that owner is no longer live (supervisor
 * cleanup of a dead process), so its locks free at once instead of on the next contender.
 */
export async function removeWorkerLocksHeldByDeadPid(input: WorkerLockInput & { pid: number }): Promise<void> {
    const discoveryDir = workerLocksDirPath({ ...input, name: 'discovery' });
    const slots = await fs.readdir(discoveryDir).catch(() => [] as string[]);
    const names = ['supervisor', 'orchestrator', 'planner', ...slots.map((slot) => `discovery/${slot}`)];
    for (const name of names) {
        const locksDirPath = workerLocksDirPath({ ...input, name });
        await removeWorkspaceFileLocksHeldByDeadPid({
            globalConfigFolderPath: input.globalConfigFolderPath,
            spec: workerLockSpec({ locksDirPath, busyCode: 'workerLockBusy', label: 'Worker' }),
            pid: input.pid,
            logger: input.logger,
        });
    }
}
