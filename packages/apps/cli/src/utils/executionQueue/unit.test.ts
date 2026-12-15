import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { newLumpExecutionId, openExecutionQueue } from './main';

describe('executionQueue', () => {
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'exec-queue-'));
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    it('keeps its folders under workers/<project>/queues/execution', async () => {
        const queue = openExecutionQueue({ globalConfigFolderPath, projectName: 'demo' });
        await queue.list('queued');
        const dir = path.join(globalConfigFolderPath, 'workers', 'demo', 'queues', 'execution');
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
