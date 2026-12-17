import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { writeLocalJson, writeMinimalLump } from '../../../testing';
import { SHARED_MODE_NO_DAEMON_MESSAGE, createTempTestDirs, removeTempTestDirs } from '../../../utils';
import { listLiveWorkerProcessLockHolders } from '../../../utils/workerLocks';
import { readWorkerState } from '../../../utils/workerState';
import { writeJsonFile } from '../../../utils/writeJsonFile';
import { command } from '../main';
import {
    localConfigFolderPath,
    makeStartHandler,
    setupStartTestRepo,
    teardownStartTestRepo,
    writeDefaultLocalJson,
    writeDefaultProjectJson,
} from './testHelpers';

const PROJECT = 'start-test-project';

describe('start command', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        const project = await setupStartTestRepo({ tmpPrefix: 'lump-start' });
        projectRoot = project.projectRoot;
        remoteDir = project.remoteDir;
        globalConfigFolderPath = project.globalConfigFolderPath;
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await teardownStartTestRepo({ projectRoot, remoteDir, globalConfigFolderPath });
    });
    const deps = () => ({ projectRoot, remoteDir, globalConfigFolderPath });
    const worker = () => ({ globalConfigFolderPath, projectName: PROJECT });
    const supervisors = () => listLiveWorkerProcessLockHolders({ ...worker(), process: 'supervisor' });

    /** Nothing launched: no supervisor lock holder and no state.json. */
    async function expectNothingLaunched() {
        expect(await supervisors()).toEqual([]);
        expect((await readWorkerState(worker())).data).toBeUndefined();
    }

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-start-bad-', remote: false });
        try {
            const handle = command.handlerMaker({
                projectRoot: dirs.projectRoot,
                localConfigFolderPath: dirs.localConfigFolderPath,
                globalConfigFolderPath: dirs.globalConfigFolderPath,
            });
            const result = await handle({ options: {}, arguments: {} });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('fails before launching when .lumpcode/local.json is missing', async () => {
        await writeMinimalLump(projectRoot, 'alpha');

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('local.json');
        await expectNothingLaunched();
    });

    it('launches the worker: a supervisor holds its lock, state.json says running, and start reports its pid and worker.log', async () => {
        await writeDefaultLocalJson(projectRoot);

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const holders = await supervisors();
        expect(holders).toHaveLength(1);
        expect(result.data.data).toEqual({ projectName: PROJECT, status: 'started', pid: holders[0]!.pid });
        expect(result.data.messages.join('\n')).toContain(`supervisor pid ${holders[0]!.pid}`);
        expect(result.data.messages.join('\n')).toContain('worker.log');
        const state = await readWorkerState(worker());
        expect(state.data).toMatchObject({ desired: 'running', projectRoot });
        expect(state.data).not.toHaveProperty('maxParallelRun');
    });

    it('stores --maxParallelRun in state.json', async () => {
        await writeDefaultLocalJson(projectRoot);
        const result = await makeStartHandler(deps())({ options: { maxParallelRun: 3 }, arguments: {} });
        expect(result.success).toBe(true);
        expect((await readWorkerState(worker())).data?.maxParallelRun).toBe(3);
    });

    it('--foreground fails naming lumpcode start and worker.log, and launches nothing', async () => {
        await writeDefaultLocalJson(projectRoot);
        const result = await makeStartHandler(deps())({ options: { foreground: true }, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toMatch(/--foreground was removed: run `lumpcode start` and read .*worker\.log/);
        await expectNothingLaunched();
    });

    it('reports a worker that is already running', async () => {
        await writeDefaultLocalJson(projectRoot);
        const first = await makeStartHandler(deps())({ options: {}, arguments: {} });
        if (!first.success) throw new Error('first start failed');

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data).toMatchObject({ status: 'alreadyRunning', pid: first.data.data!.pid });
        expect(result.data.messages[0]).toMatch(/already running \(supervisor pid \d+\)/);
        expect(await supervisors()).toHaveLength(1);
    });

    it('ignores per-daemon options with a warning that groups replaced them', async () => {
        await writeDefaultLocalJson(projectRoot);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const result = await makeStartHandler(deps())({
            options: { include: 'alpha', daemonId: 'nightly', cronSetup: '%%%' },
            arguments: {},
        });

        expect(result.success).toBe(true);
        const warned = warnSpy.mock.calls.flat().join('\n');
        expect(warned).toMatch(/--include, --daemonId, --cronSetup ignored/);
        expect(warned).toContain('.lumpcode/groups/');
    });

    it('rejects a --maxParallelRun that is not a positive integer', async () => {
        await writeDefaultLocalJson(projectRoot);

        const result = await makeStartHandler(deps())({ options: { maxParallelRun: 0 }, arguments: {} });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe('--maxParallelRun must be a positive integer.');
        await expectNothingLaunched();
    });

    describe('shared mode refuse (shared-mode-no-daemon)', () => {
        it('fails start with sharedModeNoDaemon and launches nothing', async () => {
            await writeLocalJson(localConfigFolderPath(projectRoot), { mode: 'shared', primaryBranch: 'main' });
            await writeMinimalLump(projectRoot, 'alpha');

            const result = await makeStartHandler(deps())({ options: { maxParallelRun: 2 }, arguments: {} });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toBe(SHARED_MODE_NO_DAEMON_MESSAGE);
            expect(JSON.stringify(result.data)).toContain('sharedModeNoDaemon');
            await expectNothingLaunched();
        });
    });

    it('fails start when the merged primary branch is missing', async () => {
        await writeDefaultProjectJson(projectRoot, PROJECT);
        await writeJsonFile({ filePath: path.join(projectRoot, '.lumpcode', 'local.json'), data: { mode: 'dedicated' } });
        await writeMinimalLump(projectRoot, 'alpha');

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/primaryBranch|primaryBranches|project\.json|local\.json/i);
        await expectNothingLaunched();
    });
});
