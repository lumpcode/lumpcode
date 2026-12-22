import * as crypto from 'node:crypto';
import * as path from 'node:path';

export type WorkspaceLockMode = 'wait' | 'fail';

export type WorkspaceLockWaitTimeoutReason = 'waitTimedOut';

export const WORKSPACE_LOCK_WAIT_TIMEOUT_MS = 15 * 60 * 1000;
export const WORKSPACE_LOCK_WAIT_LOG_INTERVAL_MS = 30_000;

export type WorkspaceFileLockSpec = {
  locksSubdirName: string;
  busyCode: string;
  workspacePathField: string;
  workspaceLabel: string;
  waitLogNoun: string;
  staleLogNoun: string;
  /**
   * Absolute folder that is itself the lock (worker locks): files are named
   * `<pid>.<startId>.<token>.lock`, with no path hash and no legacy single-file lock.
   */
  locksDirPath?: string;
};

export type WorkspaceFileBusyError<S extends WorkspaceFileLockSpec> = {
  code: S['busyCode'];
  message: string;
  holderPid?: number;
  holderLumpName?: string;
  reason?: WorkspaceLockWaitTimeoutReason;
} & {
  [K in S['workspacePathField']]: string;
};

export type WorkspaceLockHolder = {
  pid: number;
  lumpName: string;
  startedAt: string;
  projectName?: string;
  [key: string]: string | number | undefined;
};

export type ReleaseWorkspaceFileLockFn = (() => Promise<void>) & {
  /** Best-effort sync unlock for `process.exit` / forced interrupt paths. */
  sync: () => void;
};

export function workspaceLocksDirPath(input: {
  globalConfigFolderPath: string;
  spec: WorkspaceFileLockSpec;
}): string {
  return input.spec.locksDirPath ?? path.join(input.globalConfigFolderPath, input.spec.locksSubdirName);
}

export function workspacePathHash(workspacePath: string): string {
  return crypto.createHash('sha256').update(path.resolve(workspacePath)).digest('hex');
}

/**
 * The single-file lock name used before per-acquisition lock files. Held alongside the new lock
 * for one release so v0.10.x processes still see the path as busy; see `claimLegacyLock`.
 */
export function workspaceLegacyLockFilePath(input: {
  globalConfigFolderPath: string;
  workspacePath: string;
  spec: WorkspaceFileLockSpec;
}): string {
  return path.join(
    workspaceLocksDirPath({ globalConfigFolderPath: input.globalConfigFolderPath, spec: input.spec }),
    `${workspacePathHash(input.workspacePath)}.lock.json`,
  );
}

export function isWorkspaceFileBusyError(
  data: unknown,
  busyCode: string,
): data is Record<string, unknown> & { code: string; message: string } {
  return (
    typeof data === 'object'
    && data !== null
    && 'code' in data
    && (data as { code: string }).code === busyCode
  );
}

export function parseLockHolder(raw: string): WorkspaceLockHolder | undefined {
  try {
    const parsed = JSON.parse(raw) as WorkspaceLockHolder;
    if (typeof parsed?.pid !== 'number' || Number.isNaN(parsed.pid)) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function formatHolderClause(
  holder: WorkspaceLockHolder | undefined,
  style: 'busy' | 'held',
): string {
  if (holder?.lumpName && holder.pid) {
    return style === 'busy'
      ? ` (pid ${holder.pid}, lump "${holder.lumpName}")`
      : ` (held by lump "${holder.lumpName}" pid ${holder.pid})`;
  }
  if (holder?.pid) {
    return style === 'busy' ? ` (pid ${holder.pid})` : ` (held by pid ${holder.pid})`;
  }
  return '';
}

export function formatBusyMessage(input: {
  spec: WorkspaceFileLockSpec;
  workspacePath: string;
  holder?: WorkspaceLockHolder;
}): string {
  const { spec, workspacePath, holder } = input;
  const clause = formatHolderClause(holder, 'busy');
  if (clause) {
    return (
      `${spec.workspaceLabel} "${workspacePath}" is in use by another lumpcode run`
      + `${clause}. Wait for it to finish or stop the worker before running again.`
    );
  }
  return (
    `${spec.workspaceLabel} "${workspacePath}" is in use by another lumpcode run. `
    + `Wait for it to finish or stop the worker before running again.`
  );
}

export function formatWorkspaceFileWaitMessage(input: {
  spec: WorkspaceFileLockSpec;
  workspacePath: string;
  holder?: WorkspaceLockHolder;
}): string {
  const { spec, workspacePath, holder } = input;
  return (
    `${spec.waitLogNoun} busy at "${workspacePath}"`
    + `${formatHolderClause(holder, 'held')}; waiting…`
  );
}

export function formatWorkspaceFileStillWaitingMessage(input: {
  spec: WorkspaceFileLockSpec;
  workspacePath: string;
  holder?: WorkspaceLockHolder;
  elapsedMs: number;
}): string {
  const { spec, workspacePath, holder, elapsedMs } = input;
  const elapsedSec = Math.max(1, Math.round(elapsedMs / 1000));
  return (
    `${spec.waitLogNoun} busy at "${workspacePath}"`
    + `${formatHolderClause(holder, 'held')}; still waiting (${elapsedSec}s)…`
  );
}

export function formatWaitTimeoutMessage(input: {
  spec: WorkspaceFileLockSpec;
  workspacePath: string;
  holder?: WorkspaceLockHolder;
  waitTimeoutMs: number;
}): string {
  const { spec, workspacePath, holder, waitTimeoutMs } = input;
  return (
    `Waited ${waitTimeoutMs}ms for ${spec.waitLogNoun} "${workspacePath}"`
    + `${formatHolderClause(holder, 'held')}; giving up.`
  );
}

export function toBusyError<S extends WorkspaceFileLockSpec>(input: {
  spec: S;
  workspacePath: string;
  holder?: WorkspaceLockHolder;
  message: string;
  reason?: WorkspaceLockWaitTimeoutReason;
}): WorkspaceFileBusyError<S> {
  const { spec, workspacePath, holder, message, reason } = input;
  return {
    code: spec.busyCode,
    message,
    [spec.workspacePathField]: workspacePath,
    ...(holder?.pid !== undefined ? { holderPid: holder.pid } : {}),
    ...(holder?.lumpName !== undefined ? { holderLumpName: holder.lumpName } : {}),
    ...(reason !== undefined ? { reason } : {}),
  } as WorkspaceFileBusyError<S>;
}
