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
  type WorkspaceLockHolder,
  type WorkspaceLockMode,
  workspaceLocksDirPath,
  workspacePathHash,
} from './messages';

export {
  isWorkspaceFileBusyError,
  type ReleaseWorkspaceFileLockFn,
  type WorkspaceFileBusyError,
  type WorkspaceFileLockSpec,
  type WorkspaceLockMode,
  workspaceLocksDirPath,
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

type LockAttemptPayload = Record<string, unknown> & { pid: number; startId: string; token: string };

type TryAcquireResult =
  | { status: 'acquired'; release: ReleaseWorkspaceFileLockFn }
  | { status: 'busy'; holder?: WorkspaceLockHolder };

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
  payload: LockAttemptPayload;
  spec: WorkspaceFileLockSpec;
  logger?: Logger;
}): Promise<TryAcquireResult> {
  const { locksDir, pathHash, payload, spec, logger } = input;
  const ownFileName = `${pathHash === undefined ? '' : `${pathHash}.`}${payload.pid}.${payload.startId}.${payload.token}.lock`;
  const ownPath = path.join(locksDir, ownFileName);
  const release = releaseOwnLockFile(ownPath, payload.token);

  heldTokens.add(payload.token);
  try {
    await writeOwnLockFile(locksDir, ownPath, formatJsonFileContent({ data: payload, trailingNewline: true }));
    const other = await findOtherLiveHolder({ locksDir, pathHash, ownFileName, spec, logger });
    if (!other) return { status: 'acquired', release };
    await release();
    return { status: 'busy', holder: other.holder };
  } catch (error) {
    await release();
    throw error;
  }
}

/** Backing off and releasing are the same step: delete the attempt's own file, forget its token. */
function releaseOwnLockFile(ownPath: string, token: string): ReleaseWorkspaceFileLockFn {
  const release = async () => {
    await fs.unlink(ownPath).catch(() => {});
    heldTokens.delete(token);
  };
  return Object.assign(release, {
    sync: () => {
      try {
        fsSync.unlinkSync(ownPath);
      } catch {
        // Already gone: the token is forgotten all the same.
      }
      heldTokens.delete(token);
    },
  });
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
  const { spec, globalConfigFolderPath, workspacePath, lumpName = '', projectName, logger } = input;
  const locksDir = workspaceLocksDirPath({ globalConfigFolderPath, spec });
  const lockedPath = workspacePath ?? spec.locksDirPath;
  if (lockedPath === undefined) {
    throw new Error(`acquireWorkspaceFileLock: workspacePath is required for spec "${spec.locksSubdirName}"`);
  }
  const normalizedWorkspacePath = path.resolve(lockedPath);
  await fs.mkdir(locksDir, { recursive: true });

  const pathHash = spec.locksDirPath === undefined ? workspacePathHash(normalizedWorkspacePath) : undefined;
  const startId = await ownStartId();
  const startedAt = new Date().toISOString();
  const attemptPayload = (token: string): LockAttemptPayload => (input.payload
    ? { ...input.payload, pid: process.pid, startId, token }
    : {
        pid: process.pid,
        startId,
        token,
        lumpName,
        startedAt,
        [spec.workspacePathField]: normalizedWorkspacePath,
        ...(projectName !== undefined ? { projectName } : {}),
      });

  return retryUntilAcquired({
    spec,
    workspacePath: normalizedWorkspacePath,
    mode: input.mode,
    logger,
    waitTimeoutMs: input.waitTimeoutMs ?? WORKSPACE_LOCK_WAIT_TIMEOUT_MS,
    waitLogIntervalMs: input.waitLogIntervalMs ?? WORKSPACE_LOCK_WAIT_LOG_INTERVAL_MS,
    tryOnce: () => tryAcquireWorkspaceFileLockOnce({ locksDir, pathHash, payload: attemptPayload(crypto.randomUUID()), spec, logger }),
  });
}

/**
 * Fail mode reports busy after `FAIL_MODE_ATTEMPTS` quick looks; wait mode polls with jitter,
 * logs at once and then every `waitLogIntervalMs`, and gives up after `waitTimeoutMs`.
 */
async function retryUntilAcquired<S extends WorkspaceFileLockSpec>(input: {
  spec: S;
  workspacePath: string;
  mode: WorkspaceLockMode;
  logger: Logger | undefined;
  waitTimeoutMs: number;
  waitLogIntervalMs: number;
  tryOnce: () => Promise<TryAcquireResult>;
}): Promise<Success<ReleaseWorkspaceFileLockFn> | Failure<WorkspaceFileBusyError<S>>> {
  const { spec, workspacePath, mode, logger, waitTimeoutMs, waitLogIntervalMs, tryOnce } = input;
  const waitStartedAt = Date.now();
  let nextWaitLogMs = 0;
  for (let busyAttempts = 1; ; busyAttempts++) {
    const attempt = await tryOnce();
    if (attempt.status === 'acquired') return success(attempt.release);

    const busy = { spec, workspacePath, holder: attempt.holder };
    if (mode === 'fail') {
      if (busyAttempts >= FAIL_MODE_ATTEMPTS) return failure(toBusyError({ ...busy, message: formatBusyMessage(busy) }));
      await sleep(FAIL_MODE_RETRY_MIN_MS + jitterMs(FAIL_MODE_RETRY_JITTER_MS));
      continue;
    }

    const elapsedMs = Date.now() - waitStartedAt;
    if (elapsedMs >= waitTimeoutMs) {
      return failure(toBusyError({ ...busy, reason: 'waitTimedOut', message: formatWaitTimeoutMessage({ ...busy, waitTimeoutMs }) }));
    }
    if (elapsedMs >= nextWaitLogMs) {
      logger?.info(busyAttempts === 1
        ? formatWorkspaceFileWaitMessage(busy)
        : formatWorkspaceFileStillWaitingMessage({ ...busy, elapsedMs }));
      nextWaitLogMs = elapsedMs + waitLogIntervalMs;
    }
    // Jitter so contenders that collided do not retry in lockstep.
    await sleep(Math.min(WAIT_POLL_MS + jitterMs(BACKOFF_JITTER_MS), waitTimeoutMs - elapsedMs));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitterMs(maxMs: number): number {
  return Math.floor(Math.random() * maxMs);
}
