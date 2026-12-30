import * as path from 'node:path';

import type { Logger, SetupWorkspaceFn } from '@lumpcode/core';

import {
  acquireWorkspacePathLock,
  type ReleaseWorkspacePathLockFn,
} from '../workspacePathLock';
import { type RunLumpFromJsConfigFailure, workspacePathBusyFailure } from './failures';

/** Aborts setup shell exec when lock acquisition fails inside the hook. */
const SETUP_BLOCKED_COMMAND = 'node -e "process.exit(1)"';

export type WorkspaceLockSession = {
  releaseBranchPathLock?: ReleaseWorkspacePathLockFn;
  pendingFailure?: RunLumpFromJsConfigFailure;
};

/** A shared run's branch workspace is the execution checkout itself. */
export type WorkspaceLockHooksContext = {
  executionWorkspacePath: string;
  globalConfigFolderPath: string;
  lumpName: string;
  projectName?: string;
  logger: Logger;
};

export function createWorkspaceLockSession(): WorkspaceLockSession {
  return {};
}

function blockedSetupResult(workspacePath: string) {
  return {
    command: SETUP_BLOCKED_COMMAND,
    workspacePath,
  };
}

async function acquirePathLockOrBusy(input: {
  globalConfigFolderPath: string;
  workspacePath: string;
  lumpName: string;
  projectName?: string;
  logger: Logger;
  session: WorkspaceLockSession;
}): Promise<boolean> {
  const lockResult = await acquireWorkspacePathLock({
    globalConfigFolderPath: input.globalConfigFolderPath,
    workspacePath: input.workspacePath,
    lumpName: input.lumpName,
    mode: 'wait',
    projectName: input.projectName,
    logger: input.logger,
  });
  if (!lockResult.success) {
    input.session.pendingFailure = workspacePathBusyFailure(lockResult.data);
    return false;
  }
  input.session.releaseBranchPathLock = lockResult.data;
  return true;
}

export function withWorkspaceLockHooks(input: {
  setupWorkspaceFn: SetupWorkspaceFn;
  session: WorkspaceLockSession;
  ctx: WorkspaceLockHooksContext;
}): SetupWorkspaceFn {
  const { setupWorkspaceFn, session, ctx } = input;

  return async (setupInput) => {
    const workspacePath = path.resolve(ctx.executionWorkspacePath);

    if (
      !(await acquirePathLockOrBusy({
        globalConfigFolderPath: ctx.globalConfigFolderPath,
        workspacePath,
        lumpName: ctx.lumpName,
        projectName: ctx.projectName,
        logger: ctx.logger,
        session,
      }))
    ) {
      return blockedSetupResult(workspacePath);
    }

    return setupWorkspaceFn(setupInput);
  };
}

export async function releaseWorkspaceLockSession(session: WorkspaceLockSession): Promise<void> {
  if (session.releaseBranchPathLock) {
    await session.releaseBranchPathLock();
    session.releaseBranchPathLock = undefined;
  }
}

/** Sync unlock for forced process exit (SIGINT×2 / grace timeout). Safe in `process.on('exit')`. */
export function releaseWorkspaceLockSessionSync(session: WorkspaceLockSession): void {
  if (session.releaseBranchPathLock) {
    session.releaseBranchPathLock.sync();
    session.releaseBranchPathLock = undefined;
  }
}
