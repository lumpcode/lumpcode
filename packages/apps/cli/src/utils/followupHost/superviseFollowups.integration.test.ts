import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import {
  createFollowupHostProject,
  type FollowupHostModuleForTest,
  type FollowupHostProject,
  loadFollowupHostModule,
} from '../../testing/followupHostProject';
import { deadOwnerForTest, followupsDirForTest } from '../../testing/followupRecordFixtures';
import { execGit } from '../execGit';
import { pollUntil } from '../pollUntil';
import { readOwnStartId, readProcessStartId } from '../processStartId';
import * as workerLocks from '../workerLocks';

type ReleaseFn = () => Promise<void>;
const { acquireFollowupHostLock } = workerLocks as unknown as {
  acquireFollowupHostLock: (input: { globalConfigFolderPath: string; projectName: string; id: string }) => Promise<{ success: true; data: ReleaseFn } | { success: false; data: unknown }>;
};

const ID = 'le-super0001';
const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const S = 1_000;
const MIN = 60 * S;
const at = (ms: number) => new Date(T0 + ms);
const iso = (ms: number) => at(ms).toISOString();

describe('superviseFollowups', () => {
  let p: FollowupHostProject;
  let mod: FollowupHostModuleForTest;
  let spawned: ReturnType<typeof vi.fn<(input: { followupId: string }) => unknown>>;

  beforeEach(async () => {
    mod = await loadFollowupHostModule();
    p = await createFollowupHostProject({ prefix: 'followup-supervise-' });
    spawned = vi.fn<(input: { followupId: string }) => unknown>();
  });

  afterEach(async () => {
    await p.cleanup();
  });

  const supervise = (nowMs: number) => mod.superviseFollowups({
    ...p.worker,
    projectRoot: p.projectRoot,
    logger: createSpyLogger(),
    now: at(nowMs),
    spawnFollowupHost: spawned,
  });

  /** What a host start does to the record: a new owner and `lastStartedAt`, backoff untouched. */
  async function hostStarted(n: number, startedAtMs: number): Promise<void> {
    const record = await p.readRecord(ID);
    await p.writeRecord(ID, { ...record, owner: deadOwnerForTest(n), lastStartedAt: iso(startedAtMs) });
  }

  it('backs off 5 s, 10 s, 20 s … capped at 5 min while each run dies within 10 min, relaunching only once nextRelaunchAt is reached', async () => {
    await p.writeRecord(ID, { owner: deadOwnerForTest(0), lastStartedAt: iso(-S) });
    const expectedDelays = [5, 10, 20, 40, 80, 160, 300, 300].map((s) => s * S);
    let now = 0;

    for (const [index, delay] of expectedDelays.entries()) {
      await supervise(now);
      expect((await p.readRecord(ID))?.backoff).toEqual({
        attempts: index + 1,
        nextRelaunchAt: iso(now + delay),
        lastDeadOwner: deadOwnerForTest(index),
      });
      // The same dead owner seen again does not count as a new crash.
      await supervise(now + delay - 1);
      expect((await p.readRecord(ID))?.backoff).toMatchObject({ attempts: index + 1 });
      expect(spawned).toHaveBeenCalledTimes(index);

      await supervise(now + delay);
      expect(spawned).toHaveBeenCalledTimes(index + 1);
      expect(spawned).toHaveBeenLastCalledWith(expect.objectContaining({ followupId: ID }));

      // The relaunched host runs one second, then dies (crash, SIGKILL, OOM or init timeout look the same).
      now += delay;
      await hostStarted(index + 1, now);
      now += S;
    }
  });

  it('a run that stayed up 10 min or more resets the backoff to attempts 1 (5 s)', async () => {
    await p.writeRecord(ID, {
      owner: deadOwnerForTest(7),
      lastStartedAt: iso(-10 * MIN),
      backoff: { attempts: 6, nextRelaunchAt: iso(-11 * MIN), lastDeadOwner: deadOwnerForTest(6) },
    });

    await supervise(0);

    expect((await p.readRecord(ID))?.backoff).toEqual({ attempts: 1, nextRelaunchAt: iso(5 * S), lastDeadOwner: deadOwnerForTest(7) });
    expect(spawned).not.toHaveBeenCalled();
  });

  it('uptime falls back to startedAt when lastStartedAt is missing', async () => {
    await p.writeRecord(ID, { owner: deadOwnerForTest(1), startedAt: iso(-2 * MIN), backoff: { attempts: 2, nextRelaunchAt: iso(-MIN), lastDeadOwner: deadOwnerForTest(0) } });

    await supervise(0);

    expect((await p.readRecord(ID))?.backoff).toMatchObject({ attempts: 3, nextRelaunchAt: iso(20 * S) });
  });

  it('a closeRequest relaunches at once, ignoring backoff and dormant', async () => {
    await p.writeRecord(ID, {
      closeRequest: { reason: 'merged', requestedAt: iso(0) },
      dormant: { since: iso(-MIN), discoverySha: execGit('rev-parse origin/main', p.projectRoot) },
      backoff: { attempts: 5, nextRelaunchAt: iso(10 * MIN), lastDeadOwner: deadOwnerForTest(0) },
    });

    await supervise(0);

    expect(spawned).toHaveBeenCalledTimes(1);
  });

  it('a dormant record waits until local origin/<discoveryBranch> moves, then clears dormant and relaunches', async () => {
    await p.writeRecord(ID, { dormant: { since: iso(-MIN), discoverySha: execGit('rev-parse origin/main', p.projectRoot) } });

    await supervise(0);
    expect(spawned).not.toHaveBeenCalled();
    expect((await p.readRecord(ID))?.dormant).toBeDefined();

    execGit('commit -q --allow-empty -m moved', p.projectRoot);
    execGit('push -q origin main', p.projectRoot);
    await supervise(S);

    expect(spawned).toHaveBeenCalledTimes(1);
    expect((await p.readRecord(ID))?.dormant).toBeUndefined();
  });

  it('a dormant record without discoverySha relaunches when origin/<discoveryBranch> exists, but stays dormant when it is deleted', async () => {
    await p.writeRecord(ID, { discoveryBranch: 'feature/gone', dormant: { since: iso(-MIN) } });
    await supervise(0);
    expect(spawned).not.toHaveBeenCalled();

    await p.writeRecord(ID, { discoveryBranch: 'main', dormant: { since: iso(-MIN) } });
    await supervise(S);
    expect(spawned).toHaveBeenCalledTimes(1);
  });

  it('makes no network call: works with an unreachable origin', async () => {
    execGit(`remote set-url origin ${JSON.stringify(path.join(p.projectRoot, 'no-such-remote'))}`, p.projectRoot);
    await p.writeRecord(ID, { dormant: { since: iso(-MIN), discoverySha: 'changed-since' } });

    await supervise(0);

    expect(spawned).toHaveBeenCalledTimes(1);
  });

  it('skips a record with a live owner, and one whose host lock has a live holder', async () => {
    await p.writeRecord(ID, { owner: { pid: process.pid, startId: await readOwnStartId() } });
    await supervise(0);
    expect(spawned).not.toHaveBeenCalled();
    expect((await p.readRecord(ID))?.backoff).toBeUndefined();

    await p.writeRecord(ID, { closeRequest: { reason: 'closed', requestedAt: iso(0) } });
    const held = await acquireFollowupHostLock({ ...p.worker, id: ID });
    if (!held.success) throw new Error('expected the host lock');
    try {
      await supervise(0);
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await held.data();
    }
  });

  it('kills a dead host\'s leftover calls and clears record.calls; once and state kept', async () => {
    const call = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    call.unref();
    try {
      const startId = (await readProcessStartId(call.pid!))!;
      await p.writeRecord(ID, { calls: [{ pgid: call.pid!, startId }], once: { k: 1 }, state: { s: 1 }, lastStartedAt: iso(-S) });

      await supervise(0);

      expect(await pollUntil({ timeoutMs: 5_000, intervalMs: 20, poll: () => !isProcessAlive(call.pid!) })).toBe(true);
      expect(await p.readRecord(ID)).toMatchObject({ calls: [], once: { k: 1 }, state: { s: 1 } });
    } finally {
      try {
        process.kill(-call.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }
  });

  it('skips a corrupt record and still supervises the others', async () => {
    await p.writeRecord(ID, { closeRequest: { reason: 'closed', requestedAt: iso(0) } });
    await fs.writeFile(path.join(followupsDirForTest(p.worker), 'le-broken01.json'), '{"id":');

    await supervise(0);

    expect(spawned).toHaveBeenCalledTimes(1);
  });
});
