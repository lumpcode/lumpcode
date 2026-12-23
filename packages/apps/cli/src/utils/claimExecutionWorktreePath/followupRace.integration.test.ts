import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { openExecutionQueue } from '../executionQueue';
import { addLockedExecutionWorktree, executionWorktreePath } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import type * as processStartId from '../processStartId';
import { claimExecutionWorktreePath } from './main';

/** Runs when the owner's liveness is checked: the executor hands over (writes its record) and exits right then. */
const atLivenessCheck = vi.hoisted(() => ({ handOver: async (): Promise<void> => {} }));

vi.mock('../processStartId', async (importOriginal) => ({
  ...(await importOriginal<typeof processStartId>()),
  isOwnerProcessLive: async () => {
    await atLivenessCheck.handOver();
    return false;
  },
}));

describe('claimExecutionWorktreePath, followup record written while the claim runs', () => {
  let dirs: Awaited<ReturnType<typeof createTempTestDirs<{ prefix: string }>>>;
  let gitLock: GitCommonDirLockContext;

  beforeEach(async () => {
    dirs = await createTempTestDirs({ prefix: 'claim-path-race-' });
    initBareRemoteAndCheckout({ projectRoot: dirs.projectRoot, remoteDir: dirs.remoteDir });
    gitLock = { globalConfigFolderPath: dirs.globalConfigFolderPath, gitCwd: dirs.projectRoot, lumpName: 'l', lockMode: 'wait' };
  });

  afterEach(async () => {
    await removeTempTestDirs(dirs);
  });

  it('stays busy and keeps the worktree when its executor writes its followup record and exits after the claim read the records', async () => {
    const worker = { globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p' };
    const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
    const added = await addLockedExecutionWorktree({
      projectRoot: dirs.projectRoot,
      worktreePath,
      sha: 'HEAD',
      reason: { pid: 999_999, startId: 'dead', lumpExecutionId: 'le-race' },
      gitLock,
    });
    expect(added.success).toBe(true);
    atLivenessCheck.handOver = async () => {
      await writeFollowupRecord({ ...worker, id: 'le-race', workBranch: 'lump/l/a', workspacePath: worktreePath });
    };
    const queue = openExecutionQueue(worker);

    const claimed = await claimExecutionWorktreePath({ projectRoot: dirs.projectRoot, worktreePath, queue, gitLock, ...worker });

    expect(claimed.success && claimed.data.status).toBe('busy');
    expect(existsSync(worktreePath)).toBe(true);
  });
});
