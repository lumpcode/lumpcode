import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { LumpExecutionFile } from '../../types/LumpExecution';
import { type ExecutionQueue, openExecutionQueue } from '../executionQueue';
import { readProcessStartId } from '../processStartId';
import { readReservations } from './main';

describe('readReservations', () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('does not double-count a LumpExecution claimed between listing queued/ and running/', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'read-reservations-'));
    const queue = openExecutionQueue({ globalConfigFolderPath: tempDir, projectName: 'proj' });
    const owner = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
    const execution: LumpExecutionFile = {
      version: 1,
      id: 'le-claimed000000000',
      createdAt: new Date().toISOString(),
      trigger: 'cron',
      lumpName: 'lump',
      discoveryBranch: 'main',
      plannedSha: 'a'.repeat(40),
      baseBranch: 'main',
      contextNames: ['a'],
      branchSuffix: 'a',
    };
    await queue.enqueue(execution);

    // Simulate an executor claiming the queued item between the queued/ and running/ reads.
    const racingQueue: ExecutionQueue = {
      ...queue,
      async list(folder) {
        const entries = await queue.list(folder);
        if (folder === 'queued') await queue.claim(execution.id, owner);
        return entries;
      },
    };

    const reservations = await readReservations(racingQueue);
    expect(reservations.branches.get('lump')).toEqual(['lump/lump/a']);
    expect(reservations.contexts.get('lump')?.get('a')).toEqual({ lumpExecutionId: execution.id, queued: false });
  });
});
