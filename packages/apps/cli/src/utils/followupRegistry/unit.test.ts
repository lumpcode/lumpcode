import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { followupRecordForTest, followupsDirForTest } from '../../testing/followupRecordFixtures';
import { workerLocksDirPath } from '../workerPaths';

type FollowupRecord = Record<string, unknown> & { id: string };

/** The API the impl stage adds in `./main`. */
type FollowupRegistry = {
  create: (record: FollowupRecord) => Promise<unknown>;
  read: (id: string) => Promise<FollowupRecord | undefined>;
  list: () => Promise<FollowupRecord[]>;
  /** Read-modify-write under `locks/followups/<id>/`; `undefined` when the record is gone. */
  update: (id: string, mutate: (record: FollowupRecord) => FollowupRecord | void) => Promise<FollowupRecord | undefined>;
  remove: (id: string) => Promise<void>;
};
type FollowupRegistryModule = {
  openFollowupRegistry: (input: { globalConfigFolderPath: string; projectName: string; logger?: Logger }) => FollowupRegistry;
};
type ReleaseFn = () => Promise<void>;
type WorkerLocksModule = {
  acquireFollowupRecordLock: (input: { globalConfigFolderPath: string; projectName: string; id: string; mode?: 'wait' | 'fail'; waitTimeoutMs?: number }) => Promise<{ success: true; data: ReleaseFn } | { success: false; data: { code: string } }>;
  acquireFollowupHostLock: (input: { globalConfigFolderPath: string; projectName: string; id: string }) => Promise<{ success: true; data: ReleaseFn } | { success: false; data: { code: string } }>;
};

// followup-host: replace with static imports in the impl stage.
async function loadModules(): Promise<{ registryModule: FollowupRegistryModule; locks: WorkerLocksModule }> {
  const registryPath = './main';
  const locksPath = '../workerLocks';
  return {
    registryModule: (await import(/* @vite-ignore */ registryPath)) as FollowupRegistryModule,
    locks: (await import(/* @vite-ignore */ locksPath)) as WorkerLocksModule,
  };
}

const PROJECT_NAME = 'demo';
const ID = 'le-registry01';

describe('followupRegistry', () => {
  let globalConfigFolderPath: string;
  let registryModule: FollowupRegistryModule;
  let locks: WorkerLocksModule;
  const scope = () => ({ globalConfigFolderPath, projectName: PROJECT_NAME });
  const recordPath = (id: string) => path.join(followupsDirForTest(scope()), `${id}.json`);
  const record = (id = ID, overrides: Record<string, unknown> = {}) =>
    followupRecordForTest({ id, workspacePath: '/tmp/ws', overrides }) as FollowupRecord;

  beforeEach(async () => {
    ({ registryModule, locks } = await loadModules());
    globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'followup-registry-'));
  });

  afterEach(async () => {
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
  });

  it('create writes followups/<id>.json; read returns it; read of an unknown id is undefined', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record());

    expect(JSON.parse(await fs.readFile(recordPath(ID), 'utf8'))).toMatchObject({ version: 1, id: ID, workBranch: 'lump/l/a' });
    expect(await registry.read(ID)).toMatchObject({ id: ID, pushed: true, once: {}, state: {}, calls: [] });
    expect(await registry.read('le-missing')).toBeUndefined();
  });

  it('writes atomically: no temp file is left and the folder only ever holds whole JSON records', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record());
    await Promise.all(Array.from({ length: 20 }, (_, i) => registry.update(ID, (r) => ({ ...r, state: { i } }))));

    const names = await fs.readdir(followupsDirForTest(scope()));
    expect(names).toEqual([`${ID}.json`]);
    expect(JSON.parse(await fs.readFile(recordPath(ID), 'utf8')).state).toHaveProperty('i');
  });

  it('read and update keep fields this version does not know', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record(ID, { futureField: { nested: true } }));

    expect(await registry.read(ID)).toMatchObject({ futureField: { nested: true } });
    await registry.update(ID, (r) => ({ ...r, state: { k: 1 } }));
    expect(JSON.parse(await fs.readFile(recordPath(ID), 'utf8'))).toMatchObject({ futureField: { nested: true }, state: { k: 1 } });
  });

  it('list skips a corrupt record with a warning and returns the others', async () => {
    const logger = createSpyLogger();
    const registry = registryModule.openFollowupRegistry({ ...scope(), logger });
    await registry.create(record('le-good0001'));
    await fs.writeFile(recordPath('le-broken01'), '{"id": "le-broken01", "work');

    const listed = await registry.list();

    expect(listed.map((r) => r.id)).toEqual(['le-good0001']);
    expect(logger.warnings.some((w) => w.includes('le-broken01'))).toBe(true);
  });

  it('list ignores dotfiles and temp files, and is empty when followups/ does not exist', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    expect(await registry.list()).toEqual([]);
    await registry.create(record());
    await fs.writeFile(path.join(followupsDirForTest(scope()), '.le-hidden.json'), JSON.stringify(record('le-hidden')));
    await fs.writeFile(path.join(followupsDirForTest(scope()), 'le-partial.json.tmp'), JSON.stringify(record('le-partial')));
    expect((await registry.list()).map((r) => r.id)).toEqual([ID]);
  });

  it('concurrent updates never lose a write (read-modify-write under the record lock)', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record(ID, { state: { count: 0 } }));

    await Promise.all(Array.from({ length: 10 }, () => registry.update(ID, (r) => ({
      ...r,
      state: { count: (r.state as { count: number }).count + 1 },
    }))));

    expect((await registry.read(ID))?.state).toEqual({ count: 10 });
  });

  it('update of a missing record returns undefined and creates nothing', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    expect(await registry.update('le-missing', (r) => r)).toBeUndefined();
    await expect(fs.access(recordPath('le-missing'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('remove deletes the record, then prunes the empty locks/followups/<id>/ and locks/followupHosts/<id>/ folders', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record());
    await registry.update(ID, (r) => r);
    const host = await locks.acquireFollowupHostLock({ ...scope(), id: ID });
    if (!host.success) throw new Error('expected the host lock');
    await host.data();

    await registry.remove(ID);

    await expect(fs.access(recordPath(ID))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(workerLocksDirPath({ ...scope(), name: `followups/${ID}` }))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(workerLocksDirPath({ ...scope(), name: `followupHosts/${ID}` }))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await registry.read(ID)).toBeUndefined();
    // Resumable: removing again is a no-op.
    await expect(registry.remove(ID)).resolves.toBeUndefined();
  });

  it('an update racing a remove never brings the removed record back', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    for (let round = 0; round < 5; round++) {
      await registry.create(record());
      let removal: Promise<void> | undefined;
      // The remove starts after the update read the record and before it writes it.
      await registry.update(ID, (r) => {
        removal = registry.remove(ID);
        return { ...r, calls: [] };
      });
      await removal;
      expect(await registry.read(ID)).toBeUndefined();
    }
  });

  it('remove keeps a lock folder that a live holder still uses', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    await registry.create(record());
    const host = await locks.acquireFollowupHostLock({ ...scope(), id: ID });
    if (!host.success) throw new Error('expected the host lock');

    await registry.remove(ID);

    const hostDir = workerLocksDirPath({ ...scope(), name: `followupHosts/${ID}` });
    expect((await fs.readdir(hostDir)).filter((name) => name.endsWith('.lock'))).toHaveLength(1);
    await host.data();
  });

  it('pruning per-id lock folders never crashes a contender waiting on the record lock (no ENOENT)', async () => {
    const registry = registryModule.openFollowupRegistry(scope());
    for (let round = 0; round < 5; round++) {
      await registry.create(record());
      const held = await locks.acquireFollowupRecordLock({ ...scope(), id: ID });
      if (!held.success) throw new Error('expected the record lock');
      const contender = locks.acquireFollowupRecordLock({ ...scope(), id: ID, waitTimeoutMs: 10_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      await held.data();
      await registry.remove(ID);

      const acquired = await contender;
      expect(acquired.success).toBe(true);
      if (acquired.success) await acquired.data();
    }
  }, 60_000);
});
