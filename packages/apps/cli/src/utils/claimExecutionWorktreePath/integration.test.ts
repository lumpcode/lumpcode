import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import type { LumpExecution } from '../../types/LumpExecution';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { type ExecutionQueue, openExecutionQueue } from '../executionQueue';
import { addLockedExecutionWorktree, executionWorktreePath } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { pollUntil } from '../pollUntil';
import { readProcessStartId } from '../processStartId';
import { claimExecutionWorktreePath } from './main';

const DEAD_OWNER = { pid: 999_999, startId: 'dead' };

function lumpExecution(id: string): LumpExecution {
  return {
    version: 1,
    id,
    createdAt: new Date().toISOString(),
    trigger: 'run',
    lumpName: 'l',
    discoveryBranch: 'main',
    plannedSha: 'x',
    baseBranch: 'main',
    contextNames: ['a'],
    branchSuffix: 'a',
  };
}

describe('claimExecutionWorktreePath', () => {
  let dirs: Awaited<ReturnType<typeof createTempTestDirs<{ prefix: string }>>>;
  let gitLock: GitCommonDirLockContext;
  let queue: ExecutionQueue;
  let worktreePath: string;

  beforeEach(async () => {
    dirs = await createTempTestDirs({ prefix: 'claim-path-' });
    initBareRemoteAndCheckout({ projectRoot: dirs.projectRoot, remoteDir: dirs.remoteDir });
    gitLock = { globalConfigFolderPath: dirs.globalConfigFolderPath, gitCwd: dirs.projectRoot, lumpName: 'l', lockMode: 'wait' };
    queue = openExecutionQueue({ globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p' });
    worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
  });

  afterEach(async () => {
    await removeTempTestDirs(dirs);
  });

  const claim = () => claimExecutionWorktreePath({ projectRoot: dirs.projectRoot, worktreePath, queue, gitLock });

  async function lockedBy(owner: { pid: number; startId: string }, lumpExecutionId: string) {
    const added = await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha: 'HEAD', reason: { ...owner, lumpExecutionId }, gitLock });
    expect(added.success).toBe(true);
  }

  it('is free when no worktree is at the path', async () => {
    const result = await claim();
    expect(result.success && result.data).toEqual({ status: 'free' });
  });

  it('is busy when the lock reason names a live process', async () => {
    const live = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
    await lockedBy(live, 'le-live');

    const result = await claim();

    expect(result.success && result.data.status).toBe('busy');
    expect(result.success && result.data.status === 'busy' && result.data.message).toMatch(/^worktree busy/);
    expect(existsSync(worktreePath)).toBe(true);
  });

  it('cleans a dead owner\'s leftover from its running/ file (calls killed, worktree removed) and returns free', async () => {
    const group = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    group.unref();
    try {
      const startId = (await readProcessStartId(group.pid!))!;
      await queue.enqueueClaimed(lumpExecution('le-dead'), DEAD_OWNER);
      await queue.update('le-dead', DEAD_OWNER, {
        ...lumpExecution('le-dead'),
        leftovers: { worktreePath, calls: [{ pgid: group.pid!, startId }] },
      } as LumpExecution);
      await lockedBy(DEAD_OWNER, 'le-dead');

      const result = await claim();

      expect(result.success && result.data).toEqual({ status: 'free' });
      expect(existsSync(worktreePath)).toBe(false);
      expect(await pollUntil({ timeoutMs: 5_000, intervalMs: 20, poll: () => !isProcessAlive(group.pid!) })).toBe(true);
      // The queue file is left to orphan recovery.
      expect((await queue.list('running')).map((e) => e.item.id)).toEqual(['le-dead']);
    } finally {
      try {
        process.kill(-group.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }
  });

  it('removes the worktree of a dead owner already in done/', async () => {
    await queue.enqueueClaimed(lumpExecution('le-done'), DEAD_OWNER);
    await queue.complete('le-done', { status: 'orphaned', finishedAt: new Date().toISOString() });
    await lockedBy(DEAD_OWNER, 'le-done');

    const result = await claim();

    expect(result.success && result.data).toEqual({ status: 'free' });
    expect(existsSync(worktreePath)).toBe(false);
  });

  // workspace-handover: unskip in the impl stage.
  it.skip('is busy, kills nothing and removes nothing, when a followup record holds a dead owner\'s worktree; free once the record is gone', async () => {
    const worker = { globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p' };
    const group = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    group.unref();
    try {
      const startId = (await readProcessStartId(group.pid!))!;
      await queue.enqueueClaimed(lumpExecution('le-handed'), DEAD_OWNER);
      await queue.update('le-handed', DEAD_OWNER, {
        ...lumpExecution('le-handed'),
        leftovers: { worktreePath, calls: [{ pgid: group.pid!, startId }] },
      } as LumpExecution);
      await lockedBy(DEAD_OWNER, 'le-handed');
      await writeFollowupRecord({ ...worker, id: 'le-handed', workBranch: 'lump/l/a', workspacePath: worktreePath });
      const claimWithWorker = () => claimExecutionWorktreePath({ projectRoot: dirs.projectRoot, worktreePath, queue, gitLock, ...worker });

      const held = await claimWithWorker();

      expect(held.success && held.data).toMatchObject({ status: 'busy', message: `worktree busy: ${worktreePath} is held by followup le-handed` });
      expect(existsSync(worktreePath)).toBe(true);
      expect(isProcessAlive(group.pid!)).toBe(true);

      await removeFollowupRecord({ ...worker, id: 'le-handed' });
      const freed = await claimWithWorker();

      expect(freed.success && freed.data).toEqual({ status: 'free' });
      expect(existsSync(worktreePath)).toBe(false);
    } finally {
      try {
        process.kill(-group.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }
  });

  it('removes an unlocked worktree at the path', async () => {
    await fs.mkdir(worktreePath, { recursive: true });
    await fs.rm(worktreePath, { recursive: true });
    execGit(`worktree add --detach ${worktreePath} HEAD`, dirs.projectRoot);

    const result = await claim();

    expect(result.success && result.data).toEqual({ status: 'free' });
    expect(existsSync(worktreePath)).toBe(false);
    expect(execGit('worktree list', dirs.projectRoot).split('\n')).toHaveLength(1);
  });
});
