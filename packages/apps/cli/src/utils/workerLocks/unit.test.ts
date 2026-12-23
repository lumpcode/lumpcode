import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CLI_VERSION } from '../cliVersion';
import { readProcessStartId } from '../processStartId';
import { workerDirPath, workerLocksDirPath, workerQueueDirPath } from '../workerPaths';
import * as workerLocks from './main';
import {
  acquireContextReservationLock,
  acquireDiscoveryWorktreeSlotLock,
  acquireWorkerProcessLock,
  removeWorkerLocksHeldByDeadPid,
} from './main';

type ReleaseFn = () => Promise<void>;
type FollowupLockFn = (input: { globalConfigFolderPath: string; projectName: string; id: string; mode?: 'wait' | 'fail'; waitTimeoutMs?: number })
=> Promise<{ success: true; data: ReleaseFn } | { success: false; data: { code: string; reason?: string } }>;
/** The followup locks the `followup-host` impl stage adds. */
const followupLocks = workerLocks as unknown as { acquireFollowupRecordLock: FollowupLockFn; acquireFollowupHostLock: FollowupLockFn };

const projectName = 'demo';
const DEAD_PID = 999_999_999;

describe('workerLocks', () => {
  let globalConfigFolderPath: string;
  const base = () => ({ globalConfigFolderPath, projectName });
  const lockFiles = async (name: string) =>
    (await fs.readdir(workerLocksDirPath({ ...base(), name })).catch(() => [] as string[])).filter((f) =>
      f.endsWith('.lock'),
    );

  beforeEach(async () => {
    globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-locks-'));
  });

  afterEach(async () => {
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
  });

  it('places worker paths under workers/<project>/', () => {
    const dir = path.join(globalConfigFolderPath, 'workers', projectName);
    expect(workerDirPath(base())).toBe(dir);
    expect(workerLocksDirPath({ ...base(), name: 'discoveryWorktreeSlots/2' })).toBe(path.join(dir, 'locks', 'discoveryWorktreeSlots', '2'));
    expect(workerQueueDirPath({ ...base(), queue: 'execution' })).toBe(path.join(dir, 'queues', 'execution'));
  });

  it('names a process lock <pid>.<startId>.<token>.lock with LockFileContent', async () => {
    const result = await acquireWorkerProcessLock({ ...base(), process: 'orchestrator' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    try {
      const [file] = await lockFiles('orchestrator');
      const startId = (await readProcessStartId(process.pid)) ?? 'x';
      expect(file).toMatch(new RegExp(`^${process.pid}\\.${startId}\\.[0-9a-f-]+\\.lock$`));
      const content = JSON.parse(
        await fs.readFile(path.join(workerLocksDirPath({ ...base(), name: 'orchestrator' }), file!), 'utf8'),
      );
      expect(content).toMatchObject({ version: 1, cliVersion: CLI_VERSION, startedAt: expect.any(String) });
    } finally {
      await result.data();
    }
    expect(await lockFiles('orchestrator')).toEqual([]);
  });

  it('a second copy in fail mode is busy only while the first holds', async () => {
    const first = await acquireWorkerProcessLock({ ...base(), process: 'supervisor' });
    expect(first.success).toBe(true);
    if (!first.success) return;

    const second = await acquireWorkerProcessLock({ ...base(), process: 'supervisor' });
    expect(second.success).toBe(false);
    if (!second.success) expect(second.data.code).toBe('workerProcessBusy');

    // Another process name is another lock.
    const orchestrator = await acquireWorkerProcessLock({ ...base(), process: 'orchestrator' });
    expect(orchestrator.success).toBe(true);
    if (orchestrator.success) await orchestrator.data();

    await first.data();
    const third = await acquireWorkerProcessLock({ ...base(), process: 'supervisor' });
    expect(third.success).toBe(true);
    if (third.success) await third.data();
  });

  it('two contenders started together never both hold', async () => {
    for (let round = 0; round < 10; round++) {
      const results = await Promise.all([
        acquireWorkerProcessLock({ ...base(), process: 'orchestrator' }),
        acquireWorkerProcessLock({ ...base(), process: 'orchestrator' }),
      ]);
      expect(results.filter((r) => r.success).length).toBeLessThanOrEqual(1);
      for (const r of results) if (r.success) await r.data();
    }
    expect(await lockFiles('orchestrator')).toEqual([]);
  });

  it("deletes a dead holder's file on the next contender", async () => {
    const dir = workerLocksDirPath({ ...base(), name: 'contextReservation' });
    await fs.mkdir(dir, { recursive: true });
    const dead = path.join(dir, `${DEAD_PID}.1.dead-token.lock`);
    await fs.writeFile(dead, '{}');

    const result = await acquireContextReservationLock({ ...base(), mode: 'fail' });
    expect(result.success).toBe(true);
    await expect(fs.access(dead)).rejects.toMatchObject({ code: 'ENOENT' });
    if (!result.success) return;
    const [file] = await lockFiles('contextReservation');
    expect(JSON.parse(await fs.readFile(path.join(dir, file!), 'utf8'))).toMatchObject({ version: 1, cliVersion: CLI_VERSION });
    await result.data();
  });

  it('the context reservation lock waits for release', async () => {
    const first = await acquireContextReservationLock(base());
    expect(first.success).toBe(true);
    if (!first.success) return;

    let acquired = false;
    const waiting = acquireContextReservationLock({ ...base(), waitTimeoutMs: 10_000 }).then((r) => {
      acquired = true;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(acquired).toBe(false);

    await first.data();
    const second = await waiting;
    expect(second.success).toBe(true);
    if (second.success) await second.data();
  });

  it('the context reservation lock gives up after its wait timeout', async () => {
    const first = await acquireContextReservationLock(base());
    if (!first.success) throw new Error('expected the first acquire to succeed');
    const second = await acquireContextReservationLock({ ...base(), waitTimeoutMs: 50 });
    expect(second.success).toBe(false);
    if (!second.success) expect(second.data).toMatchObject({ code: 'contextReservationBusy', reason: 'waitTimedOut' });
    await first.data();
  });

  it('discovery worktree slot locks are exclusive per slot and independent across slots', async () => {
    const slot0 = await acquireDiscoveryWorktreeSlotLock({ ...base(), index: 0, mode: 'fail' });
    const slot1 = await acquireDiscoveryWorktreeSlotLock({ ...base(), index: 1, mode: 'fail' });
    expect(slot0.success && slot1.success).toBe(true);

    const slot0Again = await acquireDiscoveryWorktreeSlotLock({ ...base(), index: 0, mode: 'fail' });
    expect(slot0Again.success).toBe(false);
    if (!slot0Again.success) expect(slot0Again.data.code).toBe('discoveryWorktreeSlotBusy');

    if (slot0.success) await slot0.data();
    if (slot1.success) await slot1.data();
    await expect(acquireDiscoveryWorktreeSlotLock({ ...base(), index: -1 })).rejects.toThrow(/invalid index/);
  });

  it('removeWorkerLocksHeldByDeadPid removes only dead files', async () => {
    const live = await acquireDiscoveryWorktreeSlotLock({ ...base(), index: 3, mode: 'fail' });
    if (!live.success) throw new Error('expected the slot lock');
    const deadFiles = ['supervisor', 'contextReservation', 'discoveryWorktreeSlots/3'].map((name) =>
      path.join(workerLocksDirPath({ ...base(), name }), `${DEAD_PID}.1.t-${name.replace('/', '-')}.lock`),
    );
    for (const file of deadFiles) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '{}');
    }
    const otherDead = path.join(workerLocksDirPath({ ...base(), name: 'contextReservation' }), `${DEAD_PID - 1}.1.other.lock`);
    await fs.writeFile(otherDead, '{}');

    await removeWorkerLocksHeldByDeadPid({ ...base(), pid: DEAD_PID });
    for (const file of deadFiles) await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(otherDead)).resolves.toBeUndefined();
    expect(await lockFiles('discoveryWorktreeSlots/3')).toHaveLength(1);

    // The live holder's pid is alive: nothing of it is removed.
    await removeWorkerLocksHeldByDeadPid({ ...base(), pid: process.pid });
    expect(await lockFiles('discoveryWorktreeSlots/3')).toHaveLength(1);
    await live.data();
  });

  // followup-host: unskip in the impl stage.
  describe.skip('followup locks', () => {
    it('the record lock is per id under locks/followups/<id>/ and waits for release', async () => {
      const first = await followupLocks.acquireFollowupRecordLock({ ...base(), id: 'le-a' });
      if (!first.success) throw new Error('expected the record lock');
      expect(await lockFiles('followups/le-a')).toHaveLength(1);

      const other = await followupLocks.acquireFollowupRecordLock({ ...base(), id: 'le-b', mode: 'fail' });
      expect(other.success).toBe(true);
      if (other.success) await other.data();

      let acquired = false;
      const waiting = followupLocks.acquireFollowupRecordLock({ ...base(), id: 'le-a', waitTimeoutMs: 10_000 }).then((r) => {
        acquired = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(acquired).toBe(false);
      await first.data();
      const second = await waiting;
      expect(second.success).toBe(true);
      if (second.success) await second.data();
    });

    it('the host lock is fail mode under locks/followupHosts/<id>/: a second runner of the same id is busy at once', async () => {
      const first = await followupLocks.acquireFollowupHostLock({ ...base(), id: 'le-a' });
      if (!first.success) throw new Error('expected the host lock');
      expect(await lockFiles('followupHosts/le-a')).toHaveLength(1);

      const startedAt = Date.now();
      const second = await followupLocks.acquireFollowupHostLock({ ...base(), id: 'le-a' });
      expect(second.success).toBe(false);
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      const otherId = await followupLocks.acquireFollowupHostLock({ ...base(), id: 'le-b' });
      expect(otherId.success).toBe(true);
      if (otherId.success) await otherId.data();

      await first.data();
      const third = await followupLocks.acquireFollowupHostLock({ ...base(), id: 'le-a' });
      expect(third.success).toBe(true);
      if (third.success) await third.data();
    });

    it('removeWorkerLocksHeldByDeadPid also removes a dead pid\'s followups/* and followupHosts/* files', async () => {
      const deadFiles = ['followups/le-a', 'followupHosts/le-a', 'followupHosts/le-b'].map((name) =>
        path.join(workerLocksDirPath({ ...base(), name }), `${DEAD_PID}.1.t-${name.replace('/', '-')}.lock`),
      );
      for (const file of deadFiles) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, '{}');
      }
      const otherDead = path.join(workerLocksDirPath({ ...base(), name: 'followupHosts/le-a' }), `${DEAD_PID - 1}.1.other.lock`);
      await fs.writeFile(otherDead, '{}');

      await removeWorkerLocksHeldByDeadPid({ ...base(), pid: DEAD_PID });

      for (const file of deadFiles) await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.access(otherDead)).resolves.toBeUndefined();
    });

    it('a waiting contender survives its lock folder being pruned under it (ENOENT recovery)', async () => {
      const first = await acquireContextReservationLock(base());
      if (!first.success) throw new Error('expected the first acquire to succeed');
      const waiting = acquireContextReservationLock({ ...base(), waitTimeoutMs: 10_000 });
      await new Promise((resolve) => setTimeout(resolve, 100));

      await first.data();
      await fs.rm(workerLocksDirPath({ ...base(), name: 'contextReservation' }), { recursive: true, force: true });

      const second = await waiting;
      expect(second.success).toBe(true);
      if (second.success) await second.data();
    });
  });
});
