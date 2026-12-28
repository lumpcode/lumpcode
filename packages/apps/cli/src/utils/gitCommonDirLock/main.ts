import { type Failure, failure, type Logger, type Success } from '@lumpcode/core';

import { resolveGitCommonDir } from '../resolveGitCommonDir';
import {
  acquireWorkspaceFileLock,
  type WorkspaceFileBusyError,
  type WorkspaceFileLockSpec,
  type WorkspaceLockMode,
} from '../workspaceFileLock';

const GIT_COMMON_DIR_LOCK_SPEC = {
  locksSubdirName: 'git-common-dir-locks',
  busyCode: 'gitCommonDirBusy',
  workspacePathField: 'gitCommonDir',
  workspaceLabel: 'Git common dir',
  waitLogNoun: 'git common dir',
  staleLogNoun: 'git common dir lock',
} as const satisfies WorkspaceFileLockSpec;

export type GitCommonDirBusyError = WorkspaceFileBusyError<typeof GIT_COMMON_DIR_LOCK_SPEC>;

export type ReleaseGitCommonDirLockFn = () => Promise<void>;

export type GitCommonDirLockMode = WorkspaceLockMode;

/**
 * Lock context for shared-git mutations. `gitCwd` is any path in the repo
 * (execution workspace or worktree); the common dir is resolved at acquire time.
 */
export type GitCommonDirLockContext = {
  globalConfigFolderPath: string;
  /** cwd for `git rev-parse --git-common-dir` (execution workspace or worktree). */
  gitCwd: string;
  lumpName: string;
  lockMode: GitCommonDirLockMode;
  projectName?: string;
  logger?: Logger;
  waitTimeoutMs?: number;
  waitLogIntervalMs?: number;
};

export async function acquireGitCommonDirLock(
  input: GitCommonDirLockContext,
): Promise<Success<ReleaseGitCommonDirLockFn> | Failure<GitCommonDirBusyError | string>> {
  const commonDirResult = await resolveGitCommonDir({ cwd: input.gitCwd });
  if (!commonDirResult.success) {
    return commonDirResult;
  }

  return acquireWorkspaceFileLock({
    spec: GIT_COMMON_DIR_LOCK_SPEC,
    globalConfigFolderPath: input.globalConfigFolderPath,
    workspacePath: commonDirResult.data,
    lumpName: input.lumpName,
    mode: input.lockMode,
    projectName: input.projectName,
    logger: input.logger,
    waitTimeoutMs: input.waitTimeoutMs,
    waitLogIntervalMs: input.waitLogIntervalMs,
  });
}

/**
 * Holds the git common-dir lock around `fn`, always releasing it. Returns `fn`'s result flat; a lock
 * that cannot be taken (busy in `fail` mode, wait timeout, unresolvable common dir) fails with its message.
 */
export async function withGitCommonDirLock<T>(input: {
  lock: GitCommonDirLockContext;
  fn: () => Promise<Success<T> | Failure<string>>;
}): Promise<Success<T> | Failure<string>> {
  const lockResult = await acquireGitCommonDirLock(input.lock);
  if (!lockResult.success) {
    return failure(typeof lockResult.data === 'string' ? lockResult.data : lockResult.data.message);
  }
  const releaseLock = lockResult.data;
  try {
    return await input.fn();
  } finally {
    await releaseLock();
  }
}
