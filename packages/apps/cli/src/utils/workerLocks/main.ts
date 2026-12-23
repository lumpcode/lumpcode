import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Failure, Logger, Success } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { isOwnerProcessLive } from '../processStartId';
import { workerLocksDirPath } from '../workerPaths';
import {
  acquireWorkspaceFileLock,
  type ReleaseWorkspaceFileLockFn,
  removeWorkspaceFileLocksHeldByDeadPid,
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
 * `locks/sessions/`: every read-modify-write of `sessions.json`. A leaf lock: nothing else is
 * taken while it is held, and no agent data is deleted while it is held.
 */
export function acquireSessionRegistryLock(input: WaitableLockInput) {
  const locksDirPath = workerLocksDirPath({ ...input, name: 'sessions' });
  const spec = workerLockSpec({ locksDirPath, busyCode: 'sessionRegistryBusy', label: 'Session registry' });
  return acquireWorkerLock({ ...input, spec });
}

/**
 * `locks/followups/<id>/`: every read-modify-write of `followups/<id>.json`. A leaf lock: no
 * discovery slot, git lock or session registry lock is taken while it is held.
 */
export function acquireFollowupRecordLock(input: WaitableLockInput & { id: string }) {
  const locksDirPath = workerLocksDirPath({ ...input, name: `followups/${input.id}` });
  const spec = workerLockSpec({ locksDirPath, busyCode: 'followupRecordBusy', label: `Followup record ${input.id}` });
  return acquireWorkerLock({ ...input, spec });
}

/** `locks/followupHosts/<id>/`: at most one runner (host or inline close) per followup. Fail mode. */
export function acquireFollowupHostLock(input: WorkerLockInput & { id: string }) {
  const locksDirPath = workerLocksDirPath({ ...input, name: `followupHosts/${input.id}` });
  const spec = workerLockSpec({ locksDirPath, busyCode: 'followupHostBusy', label: `Followup host ${input.id}` });
  return acquireWorkerLock({ ...input, spec, mode: 'fail' });
}

/** The per-id lock folder names under `locks/<parent>/` (`followups`, `followupHosts`, `discoveryWorktreeSlots`). */
async function lockSubfolders(input: WorkerLockInput, parent: string): Promise<string[]> {
  const names = await fs.readdir(workerLocksDirPath({ ...input, name: parent })).catch(() => [] as string[]);
  return names.map((name) => `${parent}/${name}`);
}

/**
 * Deletes every worker lock file owned by `pid` once that owner is no longer live (supervisor
 * cleanup of a dead process), so its locks free at once instead of on the next contender.
 */
export async function removeWorkerLocksHeldByDeadPid(input: WorkerLockInput & { pid: number }): Promise<void> {
  const names = ['supervisor', 'orchestrator', 'contextReservation', 'sessions'];
  for (const parent of ['discoveryWorktreeSlots', 'followups', 'followupHosts']) names.push(...(await lockSubfolders(input, parent)));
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

/** A live holder of a worker lock: its owner (read from the file name) and the file's display content. */
export type WorkerLockHolder = { pid: number; startId: string; content?: LockFileContent };

/**
 * Every live file under `locks/<name>/` (pid alive and the same start id, read from the file
 * names), with its content (the CLI version `worker-status` shows). For display and for
 * signalling a long-lived process: a kill re-checks the start id first (`signalWorkerLockHolder`).
 */
export async function listLiveWorkerLockHolders(input: { globalConfigFolderPath: string; projectName: string; name: string }): Promise<WorkerLockHolder[]> {
  const dir = workerLocksDirPath(input);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const holders: WorkerLockHolder[] = [];
  for (const fileName of names.sort()) {
    const match = LOCK_FILE_NAME.exec(fileName);
    if (!match) continue;
    const owner = { pid: Number(match[1]), startId: match[2]! };
    if (!(await isOwnerProcessLive(owner))) continue;
    const content = await fs
      .readFile(path.join(dir, fileName), 'utf8')
      .then((raw) => JSON.parse(raw) as LockFileContent)
      .catch(() => undefined);
    holders.push({ ...owner, ...(content ? { content } : {}) });
  }
  return holders;
}

/** The live holders of `locks/supervisor/` or `locks/orchestrator/`. */
export function listLiveWorkerProcessLockHolders(input: { globalConfigFolderPath: string; projectName: string; process: LongLivedProcess }): Promise<WorkerLockHolder[]> {
  return listLiveWorkerLockHolders({ ...input, name: input.process });
}

/** Sends `signal` to a holder only while its pid still has the recorded start id (a reused pid is left alone). */
export async function signalWorkerLockHolder(holder: { pid: number; startId: string }, signal: NodeJS.Signals): Promise<boolean> {
  if (!(await isOwnerProcessLive(holder))) return false;
  try {
    process.kill(holder.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops processes the way every wait on a long-lived worker process does (decision 1a): SIGTERM,
 * wait up to `waitMs` for each to exit, then SIGKILL the ones left (start id re-checked before
 * each signal). Returns the pids that needed SIGKILL.
 */
export async function stopWorkerProcesses(input: {
  owners: Array<{ pid: number; startId: string }>;
  waitMs: number;
  logger?: Logger;
  label: string;
}): Promise<{ killed: number[] }> {
  const signalled = [];
  for (const owner of input.owners) {
    if (await signalWorkerLockHolder(owner, 'SIGTERM')) {
      input.logger?.info(`sent SIGTERM to the ${input.label} (pid ${owner.pid})`);
      signalled.push(owner);
    }
  }
  const deadline = Date.now() + input.waitMs;
  let alive = signalled;
  while (alive.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const still = [];
    for (const owner of alive) if (await isOwnerProcessLive(owner)) still.push(owner);
    alive = still;
  }
  const killed: number[] = [];
  for (const owner of alive) {
    if (await signalWorkerLockHolder(owner, 'SIGKILL')) {
      input.logger?.warn(`the ${input.label} (pid ${owner.pid}) did not exit ${Math.round(input.waitMs / 1000)} s after SIGTERM: killed`);
      killed.push(owner.pid);
    }
  }
  for (const owner of alive) {
    for (let i = 0; i < 100 && (await isOwnerProcessLive(owner)); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { killed };
}

/** Deletes every file under `locks/` whose holder is dead (supervisor cleanup): a live holder's file is never touched. */
export async function removeDeadWorkerLockFiles(input: WorkerLockInput): Promise<string[]> {
  const root = workerLocksDirPath({ ...input, name: '' });
  const removed: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const match = LOCK_FILE_NAME.exec(entry.name);
      if (!match || (await isOwnerProcessLive({ pid: Number(match[1]), startId: match[2]! }))) continue;
      await fs.rm(full, { force: true });
      removed.push(path.relative(root, full));
    }
  }
  await walk(root);
  if (removed.length > 0) input.logger?.info(`removed dead lock files: ${removed.join(', ')}`);
  return removed;
}
