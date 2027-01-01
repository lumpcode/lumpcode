import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger, type SpyLogger } from '../../testing/createSpyLogger';
import {
  createFollowupHostProject,
  type FollowupHostModuleForTest,
  type FollowupHostProject,
  loadFollowupHostModule,
} from '../../testing/followupHostProject';
import { execGit } from '../execGit';
import { findExecutionWorktree } from '../executionWorktree';
import { type FollowupCloseReason, openFollowupRegistry } from '../followupRegistry';
import { pollUntil } from '../pollUntil';
import { readOwnStartId } from '../processStartId';
import * as workerLocks from '../workerLocks';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';

type ReleaseFn = () => Promise<void>;
const { acquireFollowupHostLock } = workerLocks as unknown as {
  acquireFollowupHostLock: (input: { globalConfigFolderPath: string; projectName: string; id: string }) => Promise<{ success: true; data: ReleaseFn } | { success: false; data: unknown }>;
};

const ID = 'le-host00001';
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/** Sets `closeRequest` under the record lock, as `requestFollowupClose` does, so a host update cannot drop it. */
async function requestClose(p: FollowupHostProject, reason: FollowupCloseReason): Promise<void> {
  const registry = openFollowupRegistry({ ...p.worker, logger: createSpyLogger() });
  await registry.update(ID, (record) => ({ ...record, closeRequest: { reason, requestedAt: new Date().toISOString() } }));
}

/** A `followup` that writes `started` then resolves: the host stays alive until closed or stopped. */
const startedFollowup = (p: FollowupHostProject) => `  async followup() {
    const fs = await import('node:fs');
    fs.writeFileSync(${JSON.stringify(p.marker('started'))}, 'started');
  },`;

describePosix('runFollowupHost', () => {
  let p: FollowupHostProject;
  let mod: FollowupHostModuleForTest;

  beforeEach(async () => {
    mod = await loadFollowupHostModule();
    p = await createFollowupHostProject({ prefix: 'followup-host-', localJson: { maxDiscoveryWorktrees: 1 } });
  });

  afterEach(async () => {
    await p.cleanup();
  });

  function startHost(fields: { followupInitTimeoutMs?: number; closePollIntervalMs?: number } = {}) {
    const signals = new EventEmitter();
    const logger: SpyLogger = createSpyLogger();
    const outcome = mod.runFollowupHost({
      ...p.worker,
      followupId: ID,
      projectRoot: p.projectRoot,
      logger,
      signals: signals as unknown as Pick<NodeJS.Process, 'on' | 'off'>,
      ...fields,
    });
    return { signals, logger, outcome };
  }

  const waitForMarker = (name: string) => pollUntil({
    timeoutMs: 60_000,
    intervalMs: 50,
    timeoutError: `the followup never wrote ${name}`,
    poll: async () => ((await p.hasMarker(name)) ? true : undefined),
  });

  async function expectHostLockFree(): Promise<void> {
    const lock = await acquireFollowupHostLock({ ...p.worker, id: ID });
    expect(lock.success).toBe(true);
    if (lock.success) await lock.data();
  }

  async function expectClosedAndCleaned(): Promise<void> {
    expect(await p.readRecord(ID)).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(false);
    expect(p.localBranches()).not.toContain(p.workBranch);
  }

  it('returns absent when the record does not exist', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    expect(await startHost().outcome).toBe('absent');
  });

  it('returns busy, touching nothing, while another runner holds locks/followupHosts/<id>/', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    const before = await p.writeRecord(ID);
    const held = await acquireFollowupHostLock({ ...p.worker, id: ID });
    if (!held.success) throw new Error('expected the host lock');
    try {
      expect(await startHost().outcome).toBe('busy');
      expect(await p.readRecord(ID)).toEqual(before);
      expect(await p.hasMarker('started')).toBe(false);
    } finally {
      await held.data();
    }
  });

  it('starts: writes owner, lastStartedAt and empty calls (never backoff), recreates the worktree, runs followup; SIGTERM stops without closing', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID, { calls: [{ pgid: 999_997, startId: 'old' }], backoff: { attempts: 2, nextRelaunchAt: new Date(0).toISOString() } });
    const host = startHost();

    await waitForMarker('started');
    const running = await p.readRecord(ID);
    expect(running).toMatchObject({
      owner: { pid: process.pid, startId: await readOwnStartId() },
      lastStartedAt: expect.any(String),
      calls: [],
      backoff: { attempts: 2 },
    });
    expect(running?.dormant).toBeUndefined();
    const worktree = await findExecutionWorktree({ projectRoot: p.projectRoot, worktreePath: p.workspacePath });
    expect(worktree.success && worktree.data?.branch).toBe(p.workBranch);

    host.signals.emit('SIGTERM');
    expect(await host.outcome).toBe('stopped');

    const after = await p.readRecord(ID);
    expect(after).toBeDefined();
    expect(after?.closeRequest).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(true);
    await expectHostLockFree();
  }, 90_000);

  it.each(['SIGINT', 'SIGHUP'] as const)('%s also stops without closing', async (signal) => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID);
    const host = startHost();
    await waitForMarker('started');

    host.signals.emit(signal);

    expect(await host.outcome).toBe('stopped');
    expect(await p.readRecord(ID)).toBeDefined();
  }, 90_000);

  it('releases the discovery slot before followup runs (maxDiscoveryWorktrees: 1)', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID);
    const host = startHost();
    await waitForMarker('started');

    const slot = await acquireDiscoveryWorktreeSlotLock({ ...p.worker, index: 0, mode: 'fail' });
    expect(slot.success).toBe(true);
    if (slot.success) await slot.data();

    host.signals.emit('SIGTERM');
    expect(await host.outcome).toBe('stopped');
  }, 90_000);

  it('a lump without followup marks the record dormant at the discovery sha and returns dormant', async () => {
    await p.writeLumpWithFollowup(undefined);
    await p.writeRecord(ID);

    expect(await startHost().outcome).toBe('dormant');

    const record = await p.readRecord(ID);
    expect(record?.dormant).toEqual({ since: expect.any(String), discoverySha: execGit('rev-parse origin/main', p.projectRoot) });
    expect(existsSync(p.workspacePath)).toBe(true);
    await expectHostLockFree();
  }, 90_000);

  it('a dormant record is cleared once followup is back', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID, { dormant: { since: new Date(0).toISOString(), discoverySha: 'old' } });
    const host = startHost();
    await waitForMarker('started');

    expect((await p.readRecord(ID))?.dormant).toBeUndefined();
    host.signals.emit('SIGTERM');
    await host.outcome;
  }, 90_000);

  it('a lump config that fails to load returns failed and keeps the record and worktree', async () => {
    await p.writeLump('fl', 'throw new Error("config boom");\nexport default {};\n');
    await p.writeRecord(ID);

    const host = startHost();

    expect(await host.outcome).toBe('failed');
    expect(await p.readRecord(ID)).toBeDefined();
    expect(existsSync(p.workspacePath)).toBe(true);
  }, 90_000);

  it('with closeRequest set, a config without followup (or failing to load) still closes: closed, everything cleaned', async () => {
    await p.writeLumpWithFollowup(undefined);
    await p.writeRecord(ID, { closeRequest: { reason: 'closed', requestedAt: new Date().toISOString() } });

    expect(await startHost().outcome).toBe('closed');
    await expectClosedAndCleaned();
  }, 90_000);

  it('followup throwing without closeRequest: failed, record, worktree, once and state kept', async () => {
    await p.writeLumpWithFollowup('  async followup() { throw new Error("followup boom"); },');
    await p.writeRecord(ID, { once: { k: 1 }, state: { s: 'x' } });

    const host = startHost();

    expect(await host.outcome).toBe('failed');
    expect(host.logger.error.mock.calls.some(([message]) => String(message).includes('followup boom'))).toBe(true);
    expect(await p.readRecord(ID)).toMatchObject({ once: { k: 1 }, state: { s: 'x' } });
    expect(existsSync(p.workspacePath)).toBe(true);
  }, 90_000);

  it('followup throwing while closeRequest is already set: warns, closes and returns closed', async () => {
    await p.writeLumpWithFollowup('  async followup() { throw new Error("followup boom"); },');
    await p.writeRecord(ID, { closeRequest: { reason: 'merged', requestedAt: new Date().toISOString() } });

    const host = startHost();

    expect(await host.outcome).toBe('closed');
    expect(host.logger.warnings.some((w) => w.includes('followup boom'))).toBe(true);
    await expectClosedAndCleaned();
  }, 90_000);

  it('followup not returning within the init timeout: logs the error and returns failed', async () => {
    await p.writeLumpWithFollowup('  async followup() { await new Promise(() => undefined); },');
    await p.writeRecord(ID);

    const host = startHost({ followupInitTimeoutMs: 300 });

    expect(await host.outcome).toBe('failed');
    expect(host.logger.error.mock.calls.some(([message]) => String(message).includes('followup() did not return within'))).toBe(true);
    expect(await p.readRecord(ID)).toBeDefined();
    await expectHostLockFree();
  }, 90_000);

  it('a closeRequest written while running is seen by the fallback poll: closed, everything cleaned', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID);
    const host = startHost({ closePollIntervalMs: 100 });
    await waitForMarker('started');

    await requestClose(p, 'closed');

    expect(await host.outcome).toBe('closed');
    await expectClosedAndCleaned();
    await expectHostLockFree();
  }, 90_000);

  it('the followup is marked closed (lock() refused) as soon as the closeRequest is seen, while followup() still runs', async () => {
    await p.writeLumpWithFollowup(`  async followup({ lock }) {
    const fs = await import('node:fs');
    const isClosed = () => lock(async () => false).catch(() => true);
    fs.writeFileSync(${JSON.stringify(p.marker('started'))}, 'started');
    for (let i = 0; i < 200 && !(await isClosed()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (await isClosed()) fs.writeFileSync(${JSON.stringify(p.marker('sawClosed'))}, 'closed');
  },`);
    await p.writeRecord(ID);
    const host = startHost({ closePollIntervalMs: 100 });
    await waitForMarker('started');

    await requestClose(p, 'closed');

    expect(await host.outcome).toBe('closed');
    expect(await p.hasMarker('sawClosed')).toBe(true);
  }, 90_000);

  it('SIGUSR1 makes the host read the closeRequest at once, without waiting for the poll', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID);
    const host = startHost({ closePollIntervalMs: 600_000 });
    await waitForMarker('started');

    await requestClose(p, 'branchDeleted');
    host.signals.emit('SIGUSR1');

    expect(await host.outcome).toBe('closed');
    await expectClosedAndCleaned();
  }, 90_000);

  it('closeRequest with the worktree gone and origin/<workBranch> deleted still completes the close', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID, { pushed: true, closeRequest: { reason: 'branchDeleted', requestedAt: new Date().toISOString() } });
    expect(p.remoteBranches()).not.toContain(p.workBranch);

    expect(await startHost().outcome).toBe('closed');
    expect(await p.readRecord(ID)).toBeUndefined();
  }, 90_000);

  it('origin/<discoveryBranch> deleted: loads the config from workspacePath/.lumpcode with a warning', async () => {
    await p.writeLumpWithFollowup(startedFollowup(p));
    await p.writeRecord(ID, { discoveryBranch: 'feature/gone' });
    const host = startHost();

    await waitForMarker('started');
    expect(host.logger.warnings.some((w) => w.includes('feature/gone') && w.includes('.lumpcode'))).toBe(true);

    host.signals.emit('SIGTERM');
    expect(await host.outcome).toBe('stopped');
  }, 90_000);

  it('closing with context sessions at maxDiscoveryWorktrees: 1 completes (no self-deadlock) and deletes only sessions in workspacePath', async () => {
    const { openSessionRegistry } = await import('../sessionRegistry');
    const sessions = openSessionRegistry({ ...p.worker, logger: createSpyLogger() });
    const owner = { pid: process.pid, startId: await readOwnStartId() };
    const session = (sessionId: string, cwd: string) => ({
      sessionId,
      name: sessionId,
      lump: 'fl',
      context: 'a',
      command: 'claude-code',
      loadable: true,
      cwd,
      baseBranch: 'main',
      discoveryBranch: 'main',
      lifespan: 'context' as const,
      owner,
      lastUsedAt: new Date().toISOString(),
    });
    await p.writeLumpWithFollowup(startedFollowup(p));
    await fs.mkdir(p.workspacePath, { recursive: true });
    await sessions.put(session('in-workspace', p.workspacePath));
    await sessions.put(session('re-run', p.projectRoot));
    await p.writeRecord(ID, { closeRequest: { reason: 'closed', requestedAt: new Date().toISOString() } });

    expect(await startHost().outcome).toBe('closed');

    expect((await sessions.list()).map((s) => s.sessionId)).toEqual(['re-run']);
  }, 120_000);
});
