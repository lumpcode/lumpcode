import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import {
  type Failure,
  failure,
  type Logger,
  nodeErrnoCode,
  type Success,
  success,
} from '@lumpcode/core';

import { formatJsonFileContent } from '../writeJsonFile';
import {
  claimLegacyLock,
  LEGACY_LOCK_FILE_NAME,
  readLegacyLockState,
  releaseLegacyLock,
  releaseLegacyLockSync,
} from './legacyLock';
import {
  anyLockFileOwner,
  findOtherLiveHolder,
  heldTokens,
  ownerLiveness,
  ownStartId,
} from './liveness';
import {
  formatBusyMessage,
  formatWaitTimeoutMessage,
  formatWorkspaceFileStillWaitingMessage,
  formatWorkspaceFileWaitMessage,
  type ReleaseWorkspaceFileLockFn,
  toBusyError,
  WORKSPACE_LOCK_WAIT_LOG_INTERVAL_MS,
  WORKSPACE_LOCK_WAIT_TIMEOUT_MS,
  type WorkspaceFileBusyError,
  type WorkspaceFileLockSpec,
  workspaceLegacyLockFilePath,
  type WorkspaceLockHolder,
  type WorkspaceLockMode,
  workspaceLocksDirPath,
  workspacePathHash,
} from './messages';

export {
  formatWorkspaceFileStillWaitingMessage,
  formatWorkspaceFileWaitMessage,
  isWorkspaceFileBusyError,
  type ReleaseWorkspaceFileLockFn,
  WORKSPACE_LOCK_WAIT_LOG_INTERVAL_MS,
  WORKSPACE_LOCK_WAIT_TIMEOUT_MS,
  type WorkspaceFileBusyError,
  type WorkspaceFileLockSpec,
  workspaceLegacyLockFilePath,
  type WorkspaceLockHolder,
  type WorkspaceLockMode,
  workspaceLocksDirPath,
  type WorkspaceLockWaitTimeoutReason,
} from './messages';

const WAIT_POLL_MS = 500;
const BACKOFF_JITTER_MS = 250;
/**
 * Fail mode looks this many times before reporting busy: a live-looking file may belong to a
 * contender's attempt that is about to back off, not to a holder.
 */
const FAIL_MODE_ATTEMPTS = 3;
const FAIL_MODE_RETRY_MIN_MS = 20;
const FAIL_MODE_RETRY_JITTER_MS = 60;

type TryAcquireResult = { status: 'acquired' } | { status: 'busy'; holder?: WorkspaceLockHolder };

/*
 * Locking protocol. Every attempt creates its own file, `<pathHash>.<pid>.<startId>.<token>.lock`
 * with a fresh token, then lists the folder: it holds the lock only if its file is the only live
 * one for that path; otherwise it deletes its own file and backs off. A file name belongs to
 * exactly one attempt and is never reused, so deleting by name can never remove another holder's
 * lock, and liveness is read from the name, never from content.
 */
async function tryAcquireWorkspaceFileLockOnce(input: {
  locksDir: string;
  pathHash: string | undefined;
  ownFileName: string;
  /** Absent for a folder lock, which has no legacy file. */
  legacyPath: string | undefined;
  payload: Record<string, unknown> & { token: string };
  spec: WorkspaceFileLockSpec;
  logger?: Logger;
}): Promise<TryAcquireResult> {
  const { locksDir, pathHash, ownFileName, legacyPath, payload, spec, logger } = input;
  const ownPath = path.join(locksDir, ownFileName);
  const content = formatJsonFileContent({ data: payload, trailingNewline: true });

  heldTokens.add(payload.token);
  let acquired = false;
  try {
    await writeOwnLockFile(locksDir, ownPath, content);
    const other = await findOtherLiveHolder({ locksDir, pathHash, ownFileName, spec, logger });
    if (other) {
      return { status: 'busy', holder: other.holder };
    }
    if (legacyPath !== undefined) {
      const legacy = await claimLegacyLock({ legacyPath, content, spec, logger });
      if (!legacy.claimed) {
        return { status: 'busy', holder: legacy.holder };
      }
    }
    acquired = true;
    return { status: 'acquired' };
  } finally {
    if (!acquired) {
      await fs.unlink(ownPath).catch(() => {});
      heldTokens.delete(payload.token);
    }
  }
}

/** A pruned (empty, per-id) lock folder is recreated: pruning never crashes a waiting contender. */
async function writeOwnLockFile(locksDir: string, ownPath: string, content: string): Promise<void> {
  try {
    await fs.writeFile(ownPath, content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (nodeErrnoCode(error) !== 'ENOENT') throw error;
    await fs.mkdir(locksDir, { recursive: true });
    await fs.writeFile(ownPath, content, { encoding: 'utf8', flag: 'wx' });
  }
}

/**
 * Deletes every lock file in `spec`'s folder whose owner is `pid`, once that owner is no longer
 * live. Called when a process is known dead so its locks free at once instead of on the
 * next contender's listing.
 */
export async function removeWorkspaceFileLocksHeldByDeadPid(input: {
  globalConfigFolderPath: string;
  spec: WorkspaceFileLockSpec;
  pid: number;
  logger?: Logger;
}): Promise<void> {
  const { globalConfigFolderPath, spec, pid, logger } = input;
  const locksDir = workspaceLocksDirPath({ globalConfigFolderPath, spec });
  let fileNames: string[];
  try {
    fileNames = await fs.readdir(locksDir);
  } catch {
    return;
  }
  for (const fileName of fileNames) {
    const filePath = path.join(locksDir, fileName);
    const owner = anyLockFileOwner(fileName);
    if (owner?.pid === pid && !(await ownerLiveness(owner)).live) {
      logger?.info(`Removing ${spec.staleLogNoun} left by pid ${pid} at "${filePath}"`);
      await fs.unlink(filePath).catch(() => {});
      continue;
    }
    if (spec.locksDirPath === undefined && LEGACY_LOCK_FILE_NAME.test(fileName)) {
      const legacy = await readLegacyLockState(filePath);
      if (legacy.state === 'stale' && legacy.holder?.pid === pid) {
        logger?.info(`Removing ${spec.staleLogNoun} left by pid ${pid} at "${filePath}"`);
        await fs.unlink(filePath).catch(() => {});
      }
    }
  }
}

export async function acquireWorkspaceFileLock<S extends WorkspaceFileLockSpec>(input: {
  spec: S;
  globalConfigFolderPath: string;
  /** The locked path, shown in messages; defaults to `spec.locksDirPath` for a folder lock. */
  workspacePath?: string;
  lumpName?: string;
  mode: WorkspaceLockMode;
  projectName?: string;
  /** Display content of a folder lock's file, written instead of the path lock holder. */
  payload?: Record<string, unknown>;
  logger?: Logger;
  waitTimeoutMs?: number;
  waitLogIntervalMs?: number;
}): Promise<
    Success<ReleaseWorkspaceFileLockFn> | Failure<WorkspaceFileBusyError<S>>
> {
  const { spec, globalConfigFolderPath, workspacePath, lumpName = '', mode, projectName, logger } = input;
  const waitTimeoutMs = input.waitTimeoutMs ?? WORKSPACE_LOCK_WAIT_TIMEOUT_MS;
  const waitLogIntervalMs = input.waitLogIntervalMs ?? WORKSPACE_LOCK_WAIT_LOG_INTERVAL_MS;

  const locksDir = workspaceLocksDirPath({ globalConfigFolderPath, spec });
  const lockedPath = workspacePath ?? spec.locksDirPath;
  if (lockedPath === undefined) {
    throw new Error(`acquireWorkspaceFileLock: workspacePath is required for spec "${spec.locksSubdirName}"`);
  }
  const normalizedWorkspacePath = path.resolve(lockedPath);
  await fs.mkdir(locksDir, { recursive: true });

  const isFolderLock = spec.locksDirPath !== undefined;
  const pathHash = isFolderLock ? undefined : workspacePathHash(normalizedWorkspacePath);
  const legacyPath = isFolderLock
    ? undefined
    : workspaceLegacyLockFilePath({ globalConfigFolderPath, workspacePath: normalizedWorkspacePath, spec });
  const startId = await ownStartId();
  const startedAt = new Date().toISOString();

  let loggedWait = false;
  let lastWaitLogAt = 0;
  let failModeAttempts = 0;
  const waitStartedAt = Date.now();

  for (;;) {
    const token = crypto.randomUUID();
    const ownFileName = `${pathHash === undefined ? '' : `${pathHash}.`}${process.pid}.${startId}.${token}.lock`;
    const ownPath = path.join(locksDir, ownFileName);
    const payload = input.payload
      ? { ...input.payload, pid: process.pid, startId, token }
      : {
          pid: process.pid,
          startId,
          token,
          lumpName,
          startedAt,
          [spec.workspacePathField]: normalizedWorkspacePath,
          ...(projectName !== undefined ? { projectName } : {}),
        };
    const attempt = await tryAcquireWorkspaceFileLockOnce({
      locksDir,
      pathHash,
      ownFileName,
      legacyPath,
      payload,
      spec,
      logger,
    });

    if (attempt.status === 'acquired') {
      const releaseAsync = async () => {
        if (legacyPath !== undefined) await releaseLegacyLock(legacyPath, token);
        await fs.unlink(ownPath).catch(() => {});
        heldTokens.delete(token);
      };
      const release = Object.assign(releaseAsync, {
        sync: () => {
          if (legacyPath !== undefined) releaseLegacyLockSync(legacyPath, token);
          try {
            fsSync.unlinkSync(ownPath);
          } catch {
            heldTokens.delete(token);
            return;
          }
          heldTokens.delete(token);
        },
      }) satisfies ReleaseWorkspaceFileLockFn;
      return success(release);
    }

    if (mode === 'fail') {
      // Another contender's file may only be an attempt about to back off; look again
      // briefly before reporting busy.
      if (++failModeAttempts < FAIL_MODE_ATTEMPTS) {
        const delayMs = FAIL_MODE_RETRY_MIN_MS + Math.floor(Math.random() * FAIL_MODE_RETRY_JITTER_MS);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return failure(
        toBusyError({
          spec,
          workspacePath: normalizedWorkspacePath,
          holder: attempt.holder,
          message: formatBusyMessage({
            spec,
            workspacePath: normalizedWorkspacePath,
            holder: attempt.holder,
          }),
        }),
      );
    }

    const now = Date.now();
    const elapsedMs = now - waitStartedAt;
    if (elapsedMs >= waitTimeoutMs) {
      return failure(
        toBusyError({
          spec,
          workspacePath: normalizedWorkspacePath,
          holder: attempt.holder,
          reason: 'waitTimedOut',
          message: formatWaitTimeoutMessage({
            spec,
            workspacePath: normalizedWorkspacePath,
            holder: attempt.holder,
            waitTimeoutMs,
          }),
        }),
      );
    }

    if (!loggedWait || now - lastWaitLogAt >= waitLogIntervalMs) {
      logger?.info(
        loggedWait
          ? formatWorkspaceFileStillWaitingMessage({
              spec,
              workspacePath: normalizedWorkspacePath,
              holder: attempt.holder,
              elapsedMs,
            })
          : formatWorkspaceFileWaitMessage({
              spec,
              workspacePath: normalizedWorkspacePath,
              holder: attempt.holder,
            }),
      );
      loggedWait = true;
      lastWaitLogAt = now;
    }

    // Jitter so contenders that collided do not retry in lockstep.
    const pollMs = WAIT_POLL_MS + Math.floor(Math.random() * BACKOFF_JITTER_MS);
    const remainingMs = waitTimeoutMs - elapsedMs;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, remainingMs))));
  }
}
