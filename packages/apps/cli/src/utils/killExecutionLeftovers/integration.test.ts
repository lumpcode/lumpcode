import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { openExecutionQueue } from '../executionQueue';
import { addLockedExecutionWorktree, executionWorktreePath } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { pollUntil } from '../pollUntil';
import { readProcessStartId } from '../processStartId';
import { workerQueueDirPath } from '../workerPaths';
import * as killModule from './main';
import { killExecutionLeftovers } from './main';

/** The shared call killer the `followup-host` impl stage extracts from `killExecutionLeftovers`. */
const { killTrackedCalls } = killModule as unknown as {
  killTrackedCalls: (input: { calls: Array<{ pgid: number; startId: string } | { scope: string }>; label: string; logger?: unknown }) => Promise<void>;
};

const describePosix = process.platform === 'win32' ? describe.skip : describe;

function spawnGroup(): ChildProcess {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

async function waitDead(pid: number): Promise<boolean> {
  return (await pollUntil({ timeoutMs: 5_000, intervalMs: 20, poll: () => !isProcessAlive(pid) })) === true;
}

/** Every file under the queue folder with its content, to prove nothing changed. */
function snapshotQueue(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const folder of ['queued', 'running', 'done']) {
    const full = path.join(dir, folder);
    if (!existsSync(full)) continue;
    for (const name of readdirSync(full)) out[`${folder}/${name}`] = readFileSync(path.join(full, name), 'utf8');
  }
  return out;
}

describePosix('killExecutionLeftovers', () => {
  let dirs: Awaited<ReturnType<typeof createTempTestDirs<{ prefix: string }>>>;
  let gitLock: GitCommonDirLockContext;
  const children: ChildProcess[] = [];

  beforeEach(async () => {
    dirs = await createTempTestDirs({ prefix: 'kill-leftovers-' });
    initBareRemoteAndCheckout({ projectRoot: dirs.projectRoot, remoteDir: dirs.remoteDir });
    gitLock = { globalConfigFolderPath: dirs.globalConfigFolderPath, gitCwd: dirs.projectRoot, lumpName: 'l', lockMode: 'wait' };
  });

  afterEach(async () => {
    for (const child of children.splice(0)) {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }
    await removeTempTestDirs(dirs);
  });

  async function lockedWorktree(lumpExecutionId: string, branch = 'lump/l/a') {
    const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch });
    const added = await addLockedExecutionWorktree({
      projectRoot: dirs.projectRoot,
      worktreePath,
      sha: 'HEAD',
      reason: { pid: 999_999, startId: 'dead', lumpExecutionId },
      gitLock,
    });
    expect(added.success).toBe(true);
    return worktreePath;
  }

  it('kills a listed group whose start id matches, skips one whose start id differs (reused pid)', async () => {
    const matching = spawnGroup();
    const reused = spawnGroup();
    children.push(matching, reused);
    const matchingStartId = (await readProcessStartId(matching.pid!))!;
    const worktreePath = await lockedWorktree('le-dead');

    await killExecutionLeftovers({
      projectRoot: dirs.projectRoot,
      lumpExecutionId: 'le-dead',
      leftovers: {
        worktreePath,
        calls: [
          { pgid: matching.pid!, startId: matchingStartId },
          { pgid: reused.pid!, startId: 'not-its-start-id' },
        ],
      },
      gitLock,
    });

    expect(await waitDead(matching.pid!)).toBe(true);
    expect(isProcessAlive(reused.pid!)).toBe(true);
  });

  it('removes the worktree when its lock reason names the dead LumpExecution', async () => {
    const worktreePath = await lockedWorktree('le-dead');
    await killExecutionLeftovers({ projectRoot: dirs.projectRoot, lumpExecutionId: 'le-dead', leftovers: { worktreePath, calls: [] }, gitLock });
    expect(existsSync(worktreePath)).toBe(false);
  });

  it('never removes a worktree whose lock reason names another LumpExecution', async () => {
    const worktreePath = await lockedWorktree('le-new');
    await killExecutionLeftovers({ projectRoot: dirs.projectRoot, lumpExecutionId: 'le-dead', leftovers: { worktreePath, calls: [] }, gitLock });
    expect(existsSync(worktreePath)).toBe(true);
  });

  it('kills the calls but keeps the worktree of a LumpExecution a followup record holds; removes it once the record is gone', async () => {
    const worker = { globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p' };
    const group = spawnGroup();
    children.push(group);
    const startId = (await readProcessStartId(group.pid!))!;
    const worktreePath = await lockedWorktree('le-handed');
    await writeFollowupRecord({ ...worker, id: 'le-handed', workBranch: 'lump/l/a', workspacePath: worktreePath });
    const kill = () => killExecutionLeftovers({
      projectRoot: dirs.projectRoot,
      lumpExecutionId: 'le-handed',
      leftovers: { worktreePath, calls: [{ pgid: group.pid!, startId }] },
      gitLock,
      ...worker,
    });

    await kill();

    expect(await waitDead(group.pid!)).toBe(true);
    expect(existsSync(worktreePath)).toBe(true);

    await removeFollowupRecord({ ...worker, id: 'le-handed' });
    await kill();

    expect(existsSync(worktreePath)).toBe(false);
  });

  it('tolerates a worktree already removed and calls already dead; leaves every queue file unchanged; a second caller is a no-op', async () => {
    const queue = openExecutionQueue({ globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p' });
    await queue.enqueueClaimed(
      {
        version: 1,
        id: 'le-dead',
        createdAt: new Date().toISOString(),
        trigger: 'run',
        lumpName: 'l',
        discoveryBranch: 'main',
        plannedSha: 'x',
        baseBranch: 'main',
        contextNames: ['a'],
        branchSuffix: 'a',
      },
      { pid: 999_999, startId: 'dead' },
    );
    const queueDir = workerQueueDirPath({ globalConfigFolderPath: dirs.globalConfigFolderPath, projectName: 'p', queue: 'execution' });
    const before = snapshotQueue(queueDir);
    const group = spawnGroup();
    children.push(group);
    const startId = (await readProcessStartId(group.pid!))!;
    const worktreePath = await lockedWorktree('le-dead');
    const leftovers = { worktreePath, calls: [{ pgid: group.pid!, startId }, { pgid: 999_998, startId: 'gone' }] };

    await killExecutionLeftovers({ projectRoot: dirs.projectRoot, lumpExecutionId: 'le-dead', leftovers, gitLock });
    await killExecutionLeftovers({ projectRoot: dirs.projectRoot, lumpExecutionId: 'le-dead', leftovers, gitLock });

    expect(await waitDead(group.pid!)).toBe(true);
    expect(existsSync(worktreePath)).toBe(false);
    expect(snapshotQueue(queueDir)).toEqual(before);
  });

  // followup-host: unskip in the impl stage.
  it.skip('killTrackedCalls kills the recorded groups only (start id re-checked), tolerates dead ones, and touches no worktree', async () => {
    const matching = spawnGroup();
    const reused = spawnGroup();
    children.push(matching, reused);
    const matchingStartId = (await readProcessStartId(matching.pid!))!;
    const worktreePath = await lockedWorktree('le-dead');

    await killTrackedCalls({
      label: 'le-follow',
      calls: [
        { pgid: matching.pid!, startId: matchingStartId },
        { pgid: reused.pid!, startId: 'not-its-start-id' },
        { pgid: 999_998, startId: 'gone' },
      ],
    });

    expect(await waitDead(matching.pid!)).toBe(true);
    expect(isProcessAlive(reused.pid!)).toBe(true);
    expect(existsSync(worktreePath)).toBe(true);
  });
});
