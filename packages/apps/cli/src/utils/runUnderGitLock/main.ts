import { type Failure, failure, type Success } from '@lumpcode/core';

import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';

/**
 * Holds the git common-dir lock around `fn`, always releasing it. A lock that cannot be taken
 * (busy in `fail` mode, wait timeout, unresolvable common dir) becomes a `Failure` with its message.
 */
export async function runUnderGitLock<T>(input: {
  lock: GitCommonDirLockContext;
  fn: () => Promise<Success<T> | Failure<string>>;
}): Promise<Success<T> | Failure<string>> {
  const locked = await withGitCommonDirLock(input);
  if (!locked.success) return failure(typeof locked.data === 'string' ? locked.data : locked.data.message);
  return locked.data;
}
