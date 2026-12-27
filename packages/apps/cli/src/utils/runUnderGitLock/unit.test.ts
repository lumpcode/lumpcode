import { failure, success } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs, type TempTestDirs } from '../createTempTestDirs';
import { acquireGitCommonDirLock, type GitCommonDirLockContext } from '../gitCommonDirLock';
import { initLocalGitRepo } from '../initLocalGitRepo';
import { runUnderGitLock } from './main';

describe('runUnderGitLock', () => {
  let dirs: TempTestDirs & { globalConfigFolderPath: string };
  let lock: GitCommonDirLockContext;

  beforeEach(async () => {
    dirs = await createTempTestDirs({ prefix: 'run-under-git-lock-', remote: false });
    initLocalGitRepo({ cwd: dirs.projectRoot });
    lock = { globalConfigFolderPath: dirs.globalConfigFolderPath, gitCwd: dirs.projectRoot, lumpName: 't', lockMode: 'fail', projectName: 'p' };
  });

  afterEach(async () => {
    await removeTempTestDirs(dirs);
  });

  it("returns the body's success flat", async () => {
    expect(await runUnderGitLock({ lock, fn: async () => success(42) })).toEqual({ success: true, data: 42 });
  });

  it("returns the body's failure unchanged", async () => {
    expect(await runUnderGitLock({ lock, fn: async () => failure('boom') })).toEqual({ success: false, data: 'boom' });
  });

  it('fails with a string message without running the body when the lock is held in fail mode', async () => {
    const held = await acquireGitCommonDirLock(lock);
    if (!held.success) throw new Error('could not take the lock');
    let ran = false;
    try {
      const result = await runUnderGitLock({ lock, fn: async () => {
        ran = true;
        return success(undefined);
      } });
      expect(result.success).toBe(false);
      expect(typeof result.data).toBe('string');
      expect(result.data).not.toBe('');
    } finally {
      await held.data();
    }
    expect(ran).toBe(false);
  });

  it('releases the lock once the body resolves', async () => {
    await runUnderGitLock({ lock, fn: async () => failure('first') });
    expect(await runUnderGitLock({ lock, fn: async () => success('second') })).toEqual({ success: true, data: 'second' });
    const again = await acquireGitCommonDirLock(lock);
    expect(again.success).toBe(true);
    if (again.success) await again.data();
  });
});
