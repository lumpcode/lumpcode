import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { useTempDir } from '../../testing';
import { newLumpExecutionId, openExecutionQueue } from './main';

describe('executionQueue', () => {
  const globalConfigFolderPath = useTempDir('exec-queue-');

  it('keeps its folders under workers/<project>/queues/execution', async () => {
    const queue = openExecutionQueue({ globalConfigFolderPath: globalConfigFolderPath(), projectName: 'demo' });
    await queue.list('queued');
    const dir = path.join(globalConfigFolderPath(), 'workers', 'demo', 'queues', 'execution');
    expect((await fs.readdir(dir)).sort()).toEqual(['done', 'queued', 'running']);
  });

  it('newLumpExecutionId is le- then [A-Za-z0-9_-], unique, with an 8-character branch suffix', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newLumpExecutionId()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^le-[A-Za-z0-9_-]+$/);
      expect(id.slice(3, 11)).toHaveLength(8);
    }
  });
});
