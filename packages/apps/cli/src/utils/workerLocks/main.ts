import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive, type Failure, type Logger, type Success } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { readProcessStartId } from '../processStartId';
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

function lockFileContent(): LockFileContent {
    return { version: 1, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION };
}

function acquireWorkerLock<C extends string>(input: WaitableLockInput & { spec: WorkerLockSpec<C> }) {
    return acquireWorkspaceFileLock({
        spec: input.spec,
        globalConfigFolderPath: input.globalConfigFolderPath,
        mode: input.mode ?? 'wait',
        payload: lockFileContent(),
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

/** `locks/contextReservation/`: the reserving part of the orchestrator's planner and of `lumpcode run`. */
export function acquireContextReservationLock(input: WaitableLockInput) {
    const locksDirPath = workerLocksDirPath({ ...input, name: 'contextReservation' });
    const spec = workerLockSpec({ locksDirPath, busyCode: 'contextReservationBusy', label: 'Context reservation' });
    return acquireWorkerLock({ ...input, spec });
}

/** `locks/discoveryWorktreeSlots/<index>/`: one lock per discovery worktree slot (0 = the main worktree). */
export async function acquireDiscoveryWorktreeSlotLock(input: WaitableLockInput & { index: number }) {
    if (!Number.isInteger(input.index) || input.index < 0) {
        throw new Error(`acquireDiscoveryWorktreeSlotLock: invalid index ${input.index}`);
    }
    const locksDirPath = workerLocksDirPath({ ...input, name: `discoveryWorktreeSlots/${input.index}` });
    const spec = workerLockSpec({ locksDirPath, busyCode: 'discoveryWorktreeSlotBusy', label: `Discovery worktree slot ${input.index}` });
    return acquireWorkerLock({ ...input, spec });
}

/**
 * Deletes every worker lock file owned by `pid` once that owner is no longer live (supervisor
 * cleanup of a dead process), so its locks free at once instead of on the next contender.
 */
export async function removeWorkerLocksHeldByDeadPid(input: WorkerLockInput & { pid: number }): Promise<void> {
    const slotsDir = workerLocksDirPath({ ...input, name: 'discoveryWorktreeSlots' });
    const slots = await fs.readdir(slotsDir).catch(() => [] as string[]);
    const names = ['supervisor', 'orchestrator', 'contextReservation', ...slots.map((index) => `discoveryWorktreeSlots/${index}`)];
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

const LOCK_FILE_NAME = /^(\d+)\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+\.lock$/;

/**
 * The pid of a live holder of the worker lock `locks/<name>/` (pid alive and the same start id,
 * read from the file names), if any. For display and for signalling a long-lived process.
 */
export async function readLiveWorkerLockPid(input: { globalConfigFolderPath: string; projectName: string; name: string }): Promise<number | undefined> {
    const names = await fs.readdir(workerLocksDirPath(input)).catch(() => [] as string[]);
    for (const fileName of names) {
        const match = LOCK_FILE_NAME.exec(fileName);
        if (!match) continue;
        const pid = Number(match[1]);
        if (!isProcessAlive(pid, { onProbeError: 'alive' })) continue;
        const startId = await readProcessStartId(pid);
        if (startId === undefined || startId === match[2]) return pid;
    }
    return undefined;
}
