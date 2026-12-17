import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { workerStatePath } from '../workerPaths';
import { readWorkerState, resolveWorkerCapacity, writeWorkerState, type WorkerState } from './main';

describe('workerState', () => {
    let globalConfigFolderPath: string;
    const projectName = 'state-test';

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-state-'));
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    const state: WorkerState = {
        version: 1,
        desired: 'running',
        projectRoot: '/repo',
        maxParallelRun: 3,
        verbose: true,
        startedAt: '2026-12-16T10:00:00.000Z',
        cliVersion: '0.12.0',
    };

    it('reads back what it wrote, version 1', async () => {
        await writeWorkerState({ globalConfigFolderPath, projectName, state });
        const read = await readWorkerState({ globalConfigFolderPath, projectName });
        expect(read).toEqual({ success: true, data: state });
        expect(JSON.parse(await fs.readFile(workerStatePath({ globalConfigFolderPath, projectName }), 'utf8')).version).toBe(1);
    });

    it('a missing file is undefined', async () => {
        expect(await readWorkerState({ globalConfigFolderPath, projectName })).toEqual({ success: true, data: undefined });
    });

    it.each([['not json', '{'], ['another shape', JSON.stringify({ version: 2, desired: 'running' })]])('an invalid file (%s) is a Failure', async (_label, content) => {
        const filePath = workerStatePath({ globalConfigFolderPath, projectName });
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, content);
        const read = await readWorkerState({ globalConfigFolderPath, projectName });
        expect(read.success).toBe(false);
        expect(read.data).toContain(filePath);
    });

    it('writes atomically (temp file, rename): a concurrent reader never sees a partial file, and no temp file is left', async () => {
        await writeWorkerState({ globalConfigFolderPath, projectName, state });
        let writing = true;
        const reads: Array<Awaited<ReturnType<typeof readWorkerState>>> = [];
        const reader = (async () => {
            while (writing) reads.push(await readWorkerState({ globalConfigFolderPath, projectName }));
        })();
        for (let i = 0; i < 100; i++) {
            await writeWorkerState({ globalConfigFolderPath, projectName, state: { ...state, desired: i % 2 ? 'running' : 'stopped', projectRoot: `/repo/${'x'.repeat(i * 50)}` } });
        }
        writing = false;
        await reader;
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter((read) => !read.success || read.data === undefined)).toEqual([]);
        const dir = path.dirname(workerStatePath({ globalConfigFolderPath, projectName }));
        expect(await fs.readdir(dir)).toEqual(['state.json']);
    });

    it('resolveWorkerCapacity: state.json over local.json, the pool defaults to maxParallelRun', () => {
        expect(resolveWorkerCapacity({ state, localConfig: { maxParallelRun: 1 } })).toEqual({ maxParallelRun: 3, poolSize: 3 });
        expect(resolveWorkerCapacity({ state: undefined, localConfig: { maxParallelRun: 2 } })).toEqual({ maxParallelRun: 2, poolSize: 2 });
        expect(resolveWorkerCapacity({ state, localConfig: { maxDiscoveryWorktrees: 1 } })).toEqual({ maxParallelRun: 3, poolSize: 1 });
        expect(resolveWorkerCapacity({ state: undefined, localConfig: {} })).toEqual({ maxParallelRun: 1, poolSize: 1 });
    });
});
