import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { killFixtures, spawnWorkerProcessFixture } from '../../testing/workerProcessFixture';
import { CLI_VERSION } from '../cliVersion';
import { writeWorkerState } from '../workerState';
import { WORKER_NOT_RUNNING_WARNING, workerNotRunningWarning } from './main';

describe('workerNotRunningWarning', () => {
    let globalConfigFolderPath: string;
    const projectName = 'warning-test';
    const pids: number[] = [];

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-warning-'));
    });

    afterEach(async () => {
        killFixtures(pids.splice(0));
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    const writeDesired = (desired: 'running' | 'stopped') =>
        writeWorkerState({ globalConfigFolderPath, projectName, state: { version: 1, desired, projectRoot: '/repo', startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });
    const warning = () => workerNotRunningWarning({ globalConfigFolderPath, projectName });

    it('desired running and no supervisor lock holder: the line', async () => {
        await writeDesired('running');
        expect(await warning()).toBe(WORKER_NOT_RUNNING_WARNING);
        expect(WORKER_NOT_RUNNING_WARNING).toContain('lumpcode start');
        expect(WORKER_NOT_RUNNING_WARNING).not.toContain('\n');
    });

    it('a dead holder\'s lock file still warns', async () => {
        await writeDesired('running');
        const dir = path.join(globalConfigFolderPath, 'workers', projectName, 'locks', 'supervisor');
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, '999999999.1.dead.lock'), '{}');
        expect(await warning()).toBe(WORKER_NOT_RUNNING_WARNING);
    });

    it('a live holder: nothing', async () => {
        await writeDesired('running');
        const live = await spawnWorkerProcessFixture({ process: 'supervisor', globalConfigFolderPath, projectName });
        pids.push(live.pid);
        expect(await warning()).toBeUndefined();
    });

    it('desired stopped or no state.json: nothing', async () => {
        expect(await warning()).toBeUndefined();
        await writeDesired('stopped');
        expect(await warning()).toBeUndefined();
    });
});
