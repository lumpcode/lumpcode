import * as fs from 'node:fs/promises';

import { type Failure, failure, isProcessAlive, type Logger, type Success, success } from '@lumpcode/core';

import { deleteSessionsOutOfProcess } from '../deleteSessionData';
import { type FollowupCloseReason, type FollowupRecord, type FollowupRegistry, openFollowupRegistry } from '../followupRegistry';
import { normalizeWorktreePath, removeFollowupWorktree } from '../followupWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killTrackedCalls } from '../killExecutionLeftovers';
import { isOwnerProcessLive } from '../processStartId';
import { openSessionRegistry } from '../sessionRegistry';
import { acquireFollowupHostLock, removeWorkerLocksHeldByDeadPid, signalWorkerLockHolder } from '../workerLocks';
import { workerLocksDirPath } from '../workerPaths';

type Worker = { globalConfigFolderPath: string; projectName: string };

export type OnCloseHandler = (event: { reason: FollowupCloseReason }) => unknown;

/** What a running host hands the close: its handlers, scopes and in-flight work. Absent for a host that never ran `followup`. */
export type FollowupCloseHooks = {
  markClosed(): void;
  /** Resolves once the active `lock()` entries and in-flight calls ended. */
  drain(): Promise<void>;
  onClose: readonly OnCloseHandler[];
  scopeEnds: ReadonlyArray<() => unknown>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Removes `locks/followupHosts/<id>/` once empty (after the last runner released it). */
export async function pruneFollowupHostLockDir(input: Worker & { id: string }): Promise<void> {
  await fs.rmdir(workerLocksDirPath({ ...input, name: `followupHosts/${input.id}` })).catch(() => undefined);
}

async function deleteContextSessions(input: Worker & { record: FollowupRecord; projectRoot: string; logger: Logger }): Promise<void> {
  const { record, logger } = input;
  const workspace = await normalizeWorktreePath(record.workspacePath);
  const contextNames = new Set(record.contexts.map((entry) => entry.context.name));
  const cwds = new Map<string, string>();
  const sessions = openSessionRegistry({ ...input, logger });
  for (const session of await sessions.list({ lump: record.lumpName, lifespan: 'context' })) {
    cwds.set(session.cwd, await normalizeWorktreePath(session.cwd));
  }
  const taken = await sessions.take((session) => session.lifespan === 'context'
    && session.lump === record.lumpName
    && contextNames.has(session.context)
    && cwds.get(session.cwd) === workspace);
  if (taken.length === 0) return;
  await deleteSessionsOutOfProcess({ records: taken, projectRoot: input.projectRoot, globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName, logger });
}

/**
 * The close sequence, always run after any discovery slot is released and under the host lock:
 * marks closed, drains and runs `onClose` handlers (both skipped by `force`), ends the
 * ephemeral scopes, deletes the followup's 'context' sessions (same lump, a context of the run,
 * cwd in its workspace), removes the worktree and local branch, kills calls left in the record,
 * then removes the record last. Every step is best effort: close always converges.
 */
export async function closeFollowupCleanup(input: Worker & {
  id: string;
  projectRoot: string;
  registry: FollowupRegistry;
  logger: Logger;
  hooks?: FollowupCloseHooks;
  force?: boolean;
}): Promise<void> {
  const { id, registry, logger, hooks } = input;
  const step = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      logger.warn(`followup ${id}: ${label} failed during close: ${errorText(error)}`);
    }
  };
  hooks?.markClosed();
  const reason = (await registry.read(id))?.closeRequest?.reason ?? 'closed';
  if (hooks && input.force !== true) {
    await step('drain', () => hooks.drain());
    for (const handler of hooks.onClose) await step('an onClose handler', async () => handler({ reason }));
  }
  for (const end of hooks?.scopeEnds ?? []) await step('a scope end', async () => end());

  const record = await registry.read(id);
  if (record) {
    await step('context session deletion', () => deleteContextSessions({ ...input, record }));
    const gitLock: GitCommonDirLockContext = { ...input, gitCwd: input.projectRoot, lumpName: record.lumpName, lockMode: 'wait' };
    await step('worktree removal', async () => {
      const removed = await removeFollowupWorktree({
        projectRoot: input.projectRoot,
        worktreePath: record.workspacePath,
        workBranch: record.workBranch,
        lumpExecutionId: id,
        gitLock,
      });
      if (!removed.success) throw new Error(removed.data);
    });
    await killTrackedCalls({ calls: record.calls, label: id, logger });
  }
  await registry.remove(id);
  logger.info(`followup ${id} closed (${reason})`);
}

/**
 * Writes `closeRequest` (an existing one is kept: the first reason wins) and sends SIGUSR1 to a
 * live owner (start id re-checked). Returns the record, `undefined` when it is gone.
 */
export async function requestFollowupClose(input: Worker & { id: string; reason: FollowupCloseReason; logger?: Logger }): Promise<FollowupRecord | undefined> {
  const registry = openFollowupRegistry(input);
  const updated = await registry.update(input.id, (record) => (record.closeRequest
    ? record
    : { ...record, closeRequest: { reason: input.reason, requestedAt: new Date().toISOString() } }));
  if (updated?.owner && (await signalWorkerLockHolder(updated.owner, 'SIGUSR1'))) {
    input.logger?.info(`followup ${input.id}: close requested (${updated.closeRequest?.reason}), host pid ${updated.owner.pid} signalled`);
  }
  return updated;
}

async function killOwner(owner: NonNullable<FollowupRecord['owner']>, logger: Logger | undefined): Promise<void> {
  if (!(await isOwnerProcessLive(owner))) return;
  logger?.info(`killing followup host pid ${owner.pid}`);
  const kill = (target: number) => {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // already gone
    }
  };
  if (owner.detached === true) kill(-owner.pid);
  kill(owner.pid);
  for (let i = 0; i < 250 && isProcessAlive(owner.pid); i++) await new Promise((resolve) => setTimeout(resolve, 20));
}

/**
 * `followup-close --force`: writes `closeRequest`, kills a live owner (its whole group only when
 * `detached`), kills its calls, clears its dead lock files, takes the host lock and runs the
 * close without `onClose` handlers.
 */
export async function forceCloseFollowup(input: Worker & {
  projectRoot: string;
  id: string;
  reason?: FollowupCloseReason;
  logger: Logger;
}): Promise<Success<'closed' | 'absent'> | Failure<string>> {
  const { id, logger } = input;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const registry = openFollowupRegistry({ ...worker, logger });
  const record = await registry.update(id, (current) => (current.closeRequest
    ? current
    : { ...current, closeRequest: { reason: input.reason ?? 'closed', requestedAt: new Date().toISOString() } }));
  if (!record) return success('absent' as const);
  if (record.owner) {
    await killOwner(record.owner, logger);
    await removeWorkerLocksHeldByDeadPid({ ...worker, pid: record.owner.pid, logger });
  }
  await killTrackedCalls({ calls: record.calls, label: id, logger });
  const lock = await acquireFollowupHostLock({ ...worker, id });
  if (!lock.success) return failure(`followup ${id}: another runner holds its host lock: ${lock.data.message}`);
  try {
    await closeFollowupCleanup({ ...worker, id, projectRoot: input.projectRoot, registry, logger, force: true });
  } finally {
    await lock.data();
    await pruneFollowupHostLockDir({ ...worker, id });
  }
  return success('closed' as const);
}
