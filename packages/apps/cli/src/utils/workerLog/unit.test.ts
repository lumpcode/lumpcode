import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { workerLogFilePath } from '../workerPaths';
import { appendWorkerLogLine, createWorkerLogLogger } from './main';

describe('workerLog', () => {
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-log-'));
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    const logPath = () => workerLogFilePath({ globalConfigFolderPath, projectName: 'p' });
    const lines = () => readFileSync(logPath(), 'utf8').trimEnd().split('\n');

    it('writes each line whole with ISO time and its [executor <id>] prefix, in worker.log', () => {
        const logger = createWorkerLogLogger({ globalConfigFolderPath, projectName: 'p', process: 'executor le-1' });
        logger.info('started');
        logger.error('two\nlines');
        expect(logPath()).toBe(path.join(globalConfigFolderPath, 'workers', 'p', 'worker.log'));
        expect(lines()).toEqual([
            expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[executor le-1\] INFO started$/),
            expect.stringMatching(/ \[executor le-1\] ERROR two$/),
            expect.stringMatching(/ \[executor le-1\] ERROR lines$/),
        ]);
    });

    it('concurrent writers never interleave inside a line', async () => {
        const writers = ['executor le-a', 'executor le-b', 'executor le-c'];
        const long = 'x'.repeat(2_000);
        await Promise.all(writers.map(async (process) => {
            for (let i = 0; i < 50; i++) {
                appendWorkerLogLine({ filePath: logPath(), process, level: 'INFO', message: `${i} ${long}` });
                await new Promise((resolve) => setImmediate(resolve));
            }
        }));
        const all = lines();
        expect(all).toHaveLength(150);
        for (const line of all) expect(line).toMatch(/^\S+ \[executor le-[abc]\] INFO \d+ x{2000}$/);
    });

    it('writes verbose lines only with verbose', () => {
        createWorkerLogLogger({ globalConfigFolderPath, projectName: 'p', process: 'executor q' }).verbose('hidden');
        createWorkerLogLogger({ globalConfigFolderPath, projectName: 'p', process: 'executor v', verbose: true }).verbose('shown');
        expect(lines()).toEqual([expect.stringMatching(/\[executor v\] VERBOSE shown$/)]);
    });
});
