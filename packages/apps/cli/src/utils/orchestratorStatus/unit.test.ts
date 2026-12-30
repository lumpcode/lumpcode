import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createOrchestratorStatus, type OrchestratorStatus } from './main';

describe('createOrchestratorStatus', () => {
  let dir: string;
  let filePath: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orchestrator-status-'));
    filePath = path.join(dir, 'status', 'orchestrator.json');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const read = async () => JSON.parse(await fs.readFile(filePath, 'utf8')) as OrchestratorStatus;

  it('each patch rewrites the whole file atomically, with version 1 and updatedAt', async () => {
    let clock = Date.parse('2026-12-13T10:00:00Z');
    const status = createOrchestratorStatus({ filePath, now: () => new Date((clock += 1000)) });
    await status.setBranches([{ branch: 'main', remoteSha: 'a'.repeat(40) }]);
    const first = await read();
    expect(first).toMatchObject({ version: 1, watchedBranches: [{ branch: 'main', remoteSha: 'a'.repeat(40) }], discoveryWorktreeSlots: [], groups: [] });

    await status.setGroups([{ id: 'g', discoveryBranch: 'main', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok', nextFireAt: '2026-12-13T10:05:00.000Z' }]);
    const second = await read();
    // The earlier part is still there: the whole state is written each time.
    expect(second.watchedBranches).toEqual(first.watchedBranches);
    expect(second.groups).toHaveLength(1);
    expect(Date.parse(second.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
    expect(await fs.readdir(path.dirname(filePath))).toEqual(['orchestrator.json']);
  });

  it('round-trips a slot: held flag and lastMoveError, patched field by field', async () => {
    const status = createOrchestratorStatus({ filePath });
    await status.setSlot({ index: 1, held: true, branch: 'dev', refreshedSha: 'b'.repeat(40) });
    await status.setSlot({ index: 0, held: false });
    await status.setSlot({ index: 1, held: false, lastMoveError: { branch: 'dev', at: '2026-12-13T10:00:00.000Z', error: 'refreshCommand: exit 1' } });
    const written = await read();
    expect(written.discoveryWorktreeSlots).toEqual([
      { index: 0, held: false },
      { index: 1, held: false, branch: 'dev', refreshedSha: 'b'.repeat(40), lastMoveError: { branch: 'dev', at: '2026-12-13T10:00:00.000Z', error: 'refreshCommand: exit 1' } },
    ]);
    expect(status.get().discoveryWorktreeSlots).toEqual(written.discoveryWorktreeSlots);
  });

  it.skip('setHealth writes health beside the other parts and replaces it whole', async () => {
    const status = createOrchestratorStatus({ filePath });
    await status.setBranches([{ branch: 'main', remoteSha: 'a'.repeat(40) }]);
    const failedRead = { status: 'error' as const, checkedAt: '2026-12-13T10:01:00.000Z', lastOkAt: '2026-12-13T10:00:00.000Z', error: 'Could not resolve host' };
    await status.setHealth({ git: { status: 'error', read: failedRead }, agents: [] });
    expect((await read()).health).toEqual({ git: { status: 'error', read: failedRead }, agents: [] });

    const ok = { status: 'ok' as const, checkedAt: '2026-12-13T10:02:00.000Z', lastOkAt: '2026-12-13T10:02:00.000Z' };
    await status.setHealth({ git: { status: 'ok', read: ok, write: ok }, agents: [] });
    const written = await read();
    expect(written.health).toEqual({ git: { status: 'ok', read: ok, write: ok }, agents: [] });
    expect(written.watchedBranches).toEqual([{ branch: 'main', remoteSha: 'a'.repeat(40) }]);
    expect(status.get().health).toEqual(written.health);
  });

  it('concurrent patches end with the latest state on disk', async () => {
    const status = createOrchestratorStatus({ filePath });
    await Promise.all(Array.from({ length: 20 }, (_, index) => status.setSlot({ index, held: index % 2 === 0 })));
    expect((await read()).discoveryWorktreeSlots).toHaveLength(20);
  });
});
