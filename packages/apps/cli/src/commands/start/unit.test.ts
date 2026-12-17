import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeLocalJson, writeMinimalLump } from '../../testing';
import { killFixtures, WORKER_PROCESS_FIXTURE } from '../../testing/workerProcessFixture';
import { createTempTestDirs, execGit, initBareRemoteAndCheckout, MIGRATE_DAEMONS_TO_GROUPS_URL, removeTempTestDirs, sharedModeNoWorkerMessage, writeJsonFile } from '../../utils';
import { listLiveWorkerProcessLockHolders } from '../../utils/workerLocks';
import { readWorkerState } from '../../utils/workerState';
import { command } from './main';

const PROJECT = 'start-test-project';

describe('start command', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    const localConfigFolderPath = () => path.join(projectRoot, '.lumpcode');

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-start-' }));
        initBareRemoteAndCheckout({ projectRoot, remoteDir });
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
        await fs.writeFile(path.join(projectRoot, 'README.md'), '# test\n', 'utf-8');
        await writeJsonFile({ filePath: path.join(projectRoot, '.lumpcode', 'project.json'), data: { projectName: PROJECT } });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        killFixtures((await supervisors()).map((holder) => holder.pid));
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
    });

    const worker = () => ({ globalConfigFolderPath, projectName: PROJECT });
    const supervisors = () => listLiveWorkerProcessLockHolders({ ...worker(), process: 'supervisor' });
    const writeDedicatedLocalJson = () => writeLocalJson(localConfigFolderPath(), { mode: 'dedicated', primaryBranch: 'main' });
    const start = (options: Record<string, unknown> = {}) =>
        command.handlerMaker({
            projectRoot,
            localConfigFolderPath: localConfigFolderPath(),
            globalConfigFolderPath,
            // The unit suite has no CLI bundle: the fixture stands in for the supervisor.
            entryScript: WORKER_PROCESS_FIXTURE,
            lockWaitMs: 3_000,
        })({ options, arguments: {} });

    /** Nothing launched: no supervisor lock holder and no state.json. */
    async function expectNothingLaunched() {
        expect(await supervisors()).toEqual([]);
        expect((await readWorkerState(worker())).data).toBeUndefined();
    }

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-start-bad-', remote: false });
        try {
            const result = await command.handlerMaker({ ...dirs })({ options: {}, arguments: {} });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('fails before launching when .lumpcode/local.json is missing', async () => {
        await writeMinimalLump(projectRoot, 'alpha');
        const result = await start();
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('local.json');
        await expectNothingLaunched();
    });

    it('launches the worker: a supervisor holds its lock, state.json says running, and start names worker-status and worker-log', async () => {
        await writeDedicatedLocalJson();
        const result = await start();

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const holders = await supervisors();
        expect(holders).toHaveLength(1);
        expect(result.data.data).toEqual({ projectName: PROJECT, status: 'started', pid: holders[0]!.pid });
        const message = result.data.messages.join('\n');
        expect(message).toContain(`(pid ${holders[0]!.pid})`);
        expect(message).toContain('lumpcode worker-status');
        expect(message).toContain('lumpcode worker-log');
        const state = await readWorkerState(worker());
        expect(state.data).toMatchObject({ desired: 'running', projectRoot });
        expect(state.data).not.toHaveProperty('maxParallelRun');
    });

    it('stores --maxParallelRun and --verbose in state.json', async () => {
        await writeDedicatedLocalJson();
        const result = await start({ maxParallelRun: 3, verbose: true });
        expect(result.success).toBe(true);
        expect((await readWorkerState(worker())).data).toMatchObject({ maxParallelRun: 3, verbose: true });
    });

    it('rejects a --maxParallelRun that is not a positive integer', async () => {
        await writeDedicatedLocalJson();
        const result = await start({ maxParallelRun: 0 });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe('--maxParallelRun must be a positive integer.');
        await expectNothingLaunched();
    });

    it('already running: a no-op that says so with the pid', async () => {
        await writeDedicatedLocalJson();
        const first = await start();
        if (!first.success) throw new Error('first start failed');

        const result = await start();

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const pid = first.data.data!.pid;
        expect(result.data.data).toMatchObject({ status: 'alreadyRunning', pid });
        expect(result.data.messages[0]).toBe(`The worker of "${PROJECT}" is already running (pid ${pid}).`);
        expect(await supervisors()).toHaveLength(1);
    });

    it('a dirty main worktree does not block start', async () => {
        await writeDedicatedLocalJson();
        await fs.writeFile(path.join(projectRoot, 'README.md'), '# changed by hand\n', 'utf-8');
        await fs.writeFile(path.join(projectRoot, 'untracked.txt'), 'left here\n', 'utf-8');

        const result = await start();

        expect(result.success).toBe(true);
        expect(await supervisors()).toHaveLength(1);
    });

    it('refused in shared mode with code sharedModeNoWorker, launching nothing', async () => {
        await writeLocalJson(localConfigFolderPath(), { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'alpha');

        const result = await start({ maxParallelRun: 2 });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe(sharedModeNoWorkerMessage('start'));
        expect(JSON.stringify(result.data)).toContain('sharedModeNoWorker');
        await expectNothingLaunched();
    });

    it.each([
        [{ daemonId: 'nightly' }, '--daemonId', 'commit a group'],
        [{ include: 'alpha' }, '--include', 'commit a group'],
        [{ exclude: 'beta' }, '--exclude', 'commit a group'],
        [{ cronSetup: '0 * * * *' }, '--cronSetup', 'commit a group'],
        [{ lumpName: 'alpha' }, '--lumpName', 'commit a group'],
        [{ superviseOnly: true }, '--superviseOnly', 'commit a group'],
        [{ foreground: true }, '--foreground', '`lumpcode worker-log`'],
    ])('%o fails naming its replacement and launches nothing', async (options, flag, replacement) => {
        await writeDedicatedLocalJson();
        const result = await start(options);
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain(`${flag} was removed in 0.12.0`);
        expect(result.data.messages[0]).toContain(replacement);
        await expectNothingLaunched();
    });

    it('daemon files and no group on origin/<primary>: start warns once with the migrate-0-12 link, and still starts', async () => {
        await writeDedicatedLocalJson();
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'daemons'), { recursive: true });
        await fs.writeFile(path.join(projectRoot, '.lumpcode', 'daemons', 'main.json'), '{ "discoveryBranch": "main" }\n');
        execGit('add .lumpcode/daemons', projectRoot);
        execGit('commit -m daemons', projectRoot);
        execGit('push origin main', projectRoot);

        const result = await start();
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const warnings = result.data.messages.filter((message) => message.includes(MIGRATE_DAEMONS_TO_GROUPS_URL));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('.lumpcode/daemons/');
        expect(result.data.data?.status).toBe('started');
    });

    it('a committed group: start prints no daemon warning', async () => {
        await writeDedicatedLocalJson();
        for (const [file, body] of [['daemons/main.json', '{}\n'], ['groups/main.json', '{ "discoveryBranch": "main" }\n']] as const) {
            await fs.mkdir(path.dirname(path.join(projectRoot, '.lumpcode', file)), { recursive: true });
            await fs.writeFile(path.join(projectRoot, '.lumpcode', file), body);
        }
        execGit('add .lumpcode/daemons .lumpcode/groups', projectRoot);
        execGit('commit -m groups', projectRoot);
        execGit('push origin main', projectRoot);

        const result = await start();
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).not.toContain(MIGRATE_DAEMONS_TO_GROUPS_URL);
    });

    it('fails when the merged primary branch is missing', async () => {
        await writeJsonFile({ filePath: path.join(projectRoot, '.lumpcode', 'local.json'), data: { mode: 'dedicated' } });
        await writeMinimalLump(projectRoot, 'alpha');
        const result = await start();
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/primaryBranch|primaryBranches|project\.json|local\.json/i);
        await expectNothingLaunched();
    });
});
