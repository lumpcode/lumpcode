import type { Failure, Success } from '@lumpcode/core';

import {
  acquireWorkspaceFileLock,
  type ReleaseWorkspaceFileLockFn,
  type WorkspaceFileBusyError,
  type WorkspaceFileLockSpec,
  type WorkspaceLockMode,
} from '../workspaceFileLock';

const WORKSPACE_PATH_LOCK_SPEC = {
  locksSubdirName: 'workspace-path-locks',
  busyCode: 'workspacePathBusy',
  workspacePathField: 'workspacePath',
  workspaceLabel: 'Workspace path',
  waitLogNoun: 'workspace path',
  staleLogNoun: 'workspace path lock',
} as const satisfies WorkspaceFileLockSpec;

export type WorkspacePathBusyError = WorkspaceFileBusyError<typeof WORKSPACE_PATH_LOCK_SPEC>;

export type ReleaseWorkspacePathLockFn = ReleaseWorkspaceFileLockFn;

export type WorkspacePathLockMode = WorkspaceLockMode;

export async function acquireWorkspacePathLock(input: {
  globalConfigFolderPath: string;
  workspacePath: string;
  lumpName: string;
  mode: WorkspacePathLockMode;
  projectName?: string;
  logger?: Parameters<typeof acquireWorkspaceFileLock>[0]['logger'];
  waitTimeoutMs?: number;
  waitLogIntervalMs?: number;
}): Promise<Success<ReleaseWorkspacePathLockFn> | Failure<WorkspacePathBusyError>> {
  return acquireWorkspaceFileLock({
    spec: WORKSPACE_PATH_LOCK_SPEC,
    globalConfigFolderPath: input.globalConfigFolderPath,
    workspacePath: input.workspacePath,
    lumpName: input.lumpName,
    mode: input.mode,
    projectName: input.projectName,
    logger: input.logger,
    waitTimeoutMs: input.waitTimeoutMs,
    waitLogIntervalMs: input.waitLogIntervalMs,
  });
}
