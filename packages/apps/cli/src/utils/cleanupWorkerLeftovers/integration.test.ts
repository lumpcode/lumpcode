import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { killBestEffort, startGroupWithOrphan } from '../../testing/groupWithOrphan';
import type { DueItem } from '../../types/DueItem';
import { execGit } from '../execGit';
import { addLockedExecutionWorktree, executionWorktreePath } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import { openDueQueue } from '../orchestratorTick';
import { readOwnStartId, readProcessStartId } from '../processStartId';
import { mirrorRefPrefix } from '../refreshRemoteTrackingRefs';
import { acquireContextReservationLock } from '../workerLocks';
import { workerLocksDirPath, workerQueueDirPath } from '../workerPaths';
import { cleanupWorkerLeftovers } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

const describePosix = process.platform === 'win32' ? describe.skip : describe;
const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

describePosix('cleanupWorkerLeftovers', () => {
  let project: Project;
  let worker: { globalConfigFolderPath: string; projectName: string };
  const pids: number[] = [];

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'cleanup-leftovers-' });
    worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    killBestEffort(pids.splice(0));
    await project.cleanup();
  });

  const cleanup = () => cleanupWorkerLeftovers({ projectRoot: project.projectRoot, ...worker, poolSize: 1, logger: createSpyLogger() });

  /** A LumpExecution whose executor died while its agent group still runs in its worktree. */
  async function deadRunWithLiveAgent(id: string, dueItemId?: string) {
    const group = await startGroupWithOrphan({ dir: project.projectRoot, mode: 'leader-stay' });
    pids.push(group.leader, group.orphan);
    const branch = `lump/l/${id}`;
    const worktreePath = executionWorktreePath({ projectRoot: project.projectRoot, branch });
    const added = await addLockedExecutionWorktree({
      projectRoot: project.projectRoot,
      worktreePath,
      sha: 'HEAD',
      reason: { ...DEAD, lumpExecutionId: id },
      gitLock: { globalConfigFolderPath: worker.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait' },
    });
    expect(added.success).toBe(true);
    execGit(`switch -q -c ${branch}`, worktreePath);
    const leftovers = { worktreePath, calls: [{ pgid: group.leader, startId: (await readProcessStartId(group.leader))! }] };
    await project.queue.enqueueClaimed(
      { ...project.lumpExecution({ id, lumpName: 'l', contextNames: [id], ...(dueItemId ? { dueItemId, trigger: 'cron' as const } : {}) }), leftovers },
      DEAD,
    );
    return { group, worktreePath };
  }

  /** Polls the process table and the filesystem; records when the agent group died and when the worktree went. */
  function recordOrder(input: { pids: number[]; worktreePath: string }) {
    const seen: { groupDeadAt?: number; worktreeGoneAt?: number } = {};
    const timer = setInterval(() => {
      const now = performance.now();
      if (seen.groupDeadAt === undefined && input.pids.every((pid) => !isProcessAlive(pid, { onProbeError: 'dead' }))) seen.groupDeadAt = now;
      if (seen.worktreeGoneAt === undefined && !existsSync(input.worktreePath)) seen.worktreeGoneAt = now;
    }, 1);
    return { seen, stop: () => clearInterval(timer) };
  }

  it.each([
    ['a worker executor', 'cron-g-x'],
    ['a lumpcode run executor', undefined],
  ])('%s that died: its agent group is killed before its worktree is removed; its queue file is left to orphan recovery', async (_label, dueItemId) => {
    const { group, worktreePath } = await deadRunWithLiveAgent('le-deadrun000000000', dueItemId);
    const order = recordOrder({ pids: [group.leader, group.orphan], worktreePath });

    await cleanup();
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.stop();

    expect(isProcessAlive(group.leader, { onProbeError: 'dead' })).toBe(false);
    expect(isProcessAlive(group.orphan, { onProbeError: 'dead' })).toBe(false);
    expect(existsSync(worktreePath)).toBe(false);
    expect(order.seen.groupDeadAt).toBeDefined();
    expect(order.seen.worktreeGoneAt).toBeDefined();
    expect(order.seen.groupDeadAt!).toBeLessThanOrEqual(order.seen.worktreeGoneAt!);
    expect(project.localBranches()).toEqual(['main']);
    expect((await project.queue.list('running')).map(({ item }) => item.id)).toEqual(['le-deadrun000000000']);
    expect(await project.queue.list('done')).toEqual([]);
  });

  // workspace-handover: unskip in the impl stage.
  it.skip('keeps a handed-over worktree and its branch while the followup record exists (agent group still killed), removes them once it is gone', async () => {
    const id = 'le-handover00000000';
    const { group, worktreePath } = await deadRunWithLiveAgent(id);
    // An executor that handed over also leaves a lump/* branch the worktree may not hold (recreation pending).
    execGit('branch lump/l/handed-spare', project.projectRoot);
    await writeFollowupRecord({ ...worker, id, workBranch: `lump/l/${id}`, workspacePath: worktreePath });
    await writeFollowupRecord({ ...worker, id: 'le-spare', workBranch: 'lump/l/handed-spare', workspacePath: executionWorktreePath({ projectRoot: project.projectRoot, branch: 'lump/l/handed-spare' }) });

    await cleanup();

    expect(isProcessAlive(group.leader, { onProbeError: 'dead' })).toBe(false);
    expect(existsSync(worktreePath)).toBe(true);
    expect(project.localBranches().sort()).toEqual(['lump/l/handed-spare', `lump/l/${id}`, 'main']);

    await removeFollowupRecord({ ...worker, id });
    await removeFollowupRecord({ ...worker, id: 'le-spare' });
    await cleanup();

    expect(existsSync(worktreePath)).toBe(false);
    expect(project.localBranches()).toEqual(['main']);
  });

  it('deletes dead owners\' mirror refs and keeps a live owner\'s', async () => {
    const main = execGit('rev-parse HEAD', project.projectRoot);
    const dead = `${mirrorRefPrefix}${DEAD.pid}-${DEAD.startId}/1/main`;
    const live = `${mirrorRefPrefix}${process.pid}-${await readOwnStartId()}/1/main`;
    execGit(`update-ref ${dead} ${main}`, project.projectRoot);
    execGit(`update-ref ${live} ${main}`, project.projectRoot);

    await cleanup();

    expect(execGit(`for-each-ref '--format=%(refname)' ${mirrorRefPrefix}`, project.projectRoot).split('\n').filter(Boolean)).toEqual([live]);
  });

  it('deletes dead lock files and keeps a live one', async () => {
    const held = await acquireContextReservationLock({ ...worker, mode: 'fail' });
    if (!held.success) throw new Error('lock');
    const slotDir = workerLocksDirPath({ ...worker, name: 'discoveryWorktreeSlots/2' });
    const orchestratorDir = workerLocksDirPath({ ...worker, name: 'orchestrator' });
    for (const dir of [slotDir, orchestratorDir]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${DEAD.pid}.${DEAD.startId}.deadtoken.lock`), '{}');
    }
    try {
      await cleanup();
      expect(await fs.readdir(slotDir)).toEqual([]);
      expect(await fs.readdir(orchestratorDir)).toEqual([]);
      const live = await fs.readdir(workerLocksDirPath({ ...worker, name: 'contextReservation' }));
      expect(live).toHaveLength(1);
      expect(live[0]).toMatch(new RegExp(`^${process.pid}\\.`));
    } finally {
      await held.data();
    }
  });

  it('deletes done/ files of both queues older than logRetention and keeps recent ones', async () => {
    const dueQueue = openDueQueue(worker);
    const due = (id: string): DueItem => ({ version: 1, id, createdAt: new Date().toISOString(), trigger: 'cron', dueAt: '2026-12-01T10:00:00.000Z', groupId: 'g', lumpName: 'l', cyclePosition: 0 });
    for (const id of ['cron-g-old', 'cron-g-new']) {
      await dueQueue.enqueue(due(id));
      await dueQueue.cancelQueued(id, { status: 'cancelled', finishedAt: new Date().toISOString() });
    }
    for (const id of ['le-old', 'le-new']) {
      await project.queue.enqueue(project.lumpExecution({ id, lumpName: 'l', contextNames: [id] }));
      await project.queue.cancelQueued(id, { status: 'cancelled', finishedAt: new Date().toISOString() });
    }
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const dueDone = path.join(workerQueueDirPath({ ...worker, queue: 'due' }), 'done');
    const executionDone = path.join(workerQueueDirPath({ ...worker, queue: 'execution' }), 'done');
    await fs.utimes(path.join(dueDone, 'cron-g-old.json'), old, old);
    await fs.utimes(path.join(executionDone, 'le-old.json'), old, old);

    await cleanup();

    expect(await fs.readdir(dueDone)).toEqual(['cron-g-new.json']);
    expect(await fs.readdir(executionDone)).toEqual(['le-new.json']);
  });
});
