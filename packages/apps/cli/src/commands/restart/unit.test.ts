import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { isProcessAlive } from '@lumpcode/core';

import { createDaemonCommandTestProject, writeLocalJson } from '../../testing';
import { killFixtures, spawnWorkerProcessFixture, WORKER_PROCESS_FIXTURE } from '../../testing/workerProcessFixture';
import { CLI_VERSION } from '../../utils/cliVersion';
import { openExecutionQueue } from '../../utils/executionQueue';
import { readProcessStartId } from '../../utils/processStartId';
import { listLiveWorkerProcessLockHolders } from '../../utils/workerLocks';
import { workerQueueDirPath } from '../../utils/workerPaths';
import { readWorkerState, writeWorkerState } from '../../utils/workerState';
import { command as restartCommand } from './main';
import { SHARED_MODE_NO_DAEMON_MESSAGE, createTempTestDirs, removeTempTestDirs } from '../../utils';

describe('restart command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    const projectName = 'restart-test-project';
    const pids: number[] = [];

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createDaemonCommandTestProject({ prefix: 'lump-restart-', projectName }));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        killFixtures([...pids.splice(0), ...(await holders('supervisor')).map((holder) => holder.pid), ...(await holders('orchestrator')).map((holder) => holder.pid)]);
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    function makeRestartHandler(
        overrides: Partial<Parameters<typeof restartCommand.handlerMaker>[0]> = {},
    ) {
        return restartCommand.handlerMaker({
            projectRoot,
            localConfigFolderPath,
            globalConfigFolderPath,
            entryScript: WORKER_PROCESS_FIXTURE,
            processExitWaitMs: 2_000,
            lockWaitMs: 3_000,
            ...overrides,
        });
    }

    const worker = () => ({ globalConfigFolderPath, projectName });
    const holders = (process: 'supervisor' | 'orchestrator') => listLiveWorkerProcessLockHolders({ ...worker(), process });
    const writeState = (extra: { maxParallelRun?: number; verbose?: boolean } = {}) =>
        writeWorkerState({ ...worker(), state: { version: 1, desired: 'running', projectRoot, ...extra, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });

    /** A running worker: a fixture supervisor and a fixture orchestrator holding their locks. */
    async function runningWorker(mode: 'stay' | 'ignore-term' = 'stay') {
        const supervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker(), mode, detached: true });
        const orchestrator = await spawnWorkerProcessFixture({ process: 'orchestrator', ...worker(), mode, detached: true });
        pids.push(supervisor.pid, orchestrator.pid);
        return { supervisor, orchestrator };
    }

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-restart-bad-', remote: false });
        try {
            const handle = restartCommand.handlerMaker({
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

    it('fails sharedModeNoDaemon when local.json mode is shared (shared-mode-no-daemon)', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        const { supervisor } = await runningWorker();
        const result = await makeRestartHandler()({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe(SHARED_MODE_NO_DAEMON_MESSAGE);
        expect(JSON.stringify(result.data)).toContain('sharedModeNoDaemon');
        expect((await holders('supervisor')).map((holder) => holder.pid)).toEqual([supervisor.pid]);
    });

    it('the old supervisor and orchestrator exit before the new supervisor starts; no orchestrator is relaunched meanwhile; a running executor is untouched', async () => {
        await writeState();
        const old = await runningWorker();
        const executor = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
        executor.unref();
        pids.push(executor.pid!);
        const queue = openExecutionQueue(worker());
        await queue.enqueueClaimed(
            { version: 1, id: 'le-running00000000', createdAt: new Date().toISOString(), dueItemId: 'cron-g-x', trigger: 'cron', lumpName: 'alpha', discoveryBranch: 'main', plannedSha: 'abc', baseBranch: 'main', contextNames: ['c'], branchSuffix: 'c' },
            { pid: executor.pid!, startId: (await readProcessStartId(executor.pid!)) ?? 'x' },
        );
        const runningDir = path.join(workerQueueDirPath({ ...worker(), queue: 'execution' }), 'running');
        const runningBefore = Object.fromEntries(await Promise.all((await fs.readdir(runningDir)).map(async (name) => [name, await fs.readFile(path.join(runningDir, name), 'utf8')])));

        const result = await makeRestartHandler()({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(isProcessAlive(old.supervisor.pid, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(old.orchestrator.pid, { onProbeError: 'dead' })).toBe(false);
        const supervisors = await holders('supervisor');
        expect(supervisors).toHaveLength(1);
        expect(supervisors[0]!.pid).not.toBe(old.supervisor.pid);
        expect(result.data.data).toEqual({ projectName, status: 'started', pid: supervisors[0]!.pid });
        expect(await holders('orchestrator')).toEqual([]);
        expect(isProcessAlive(executor.pid!)).toBe(true);
        const runningAfter = Object.fromEntries(await Promise.all((await fs.readdir(runningDir)).map(async (name) => [name, await fs.readFile(path.join(runningDir, name), 'utf8')])));
        expect(runningAfter).toEqual(runningBefore);
    });

    it('keeps the stored maxParallelRun and verbose; new ones replace them', async () => {
        await writeState({ maxParallelRun: 3, verbose: true });
        await runningWorker();

        expect((await makeRestartHandler()({ options: {}, arguments: {} })).success).toBe(true);
        expect((await readWorkerState(worker())).data).toMatchObject({ desired: 'running', maxParallelRun: 3, verbose: true });

        expect((await makeRestartHandler()({ options: { maxParallelRun: 5 }, arguments: {} })).success).toBe(true);
        expect((await readWorkerState(worker())).data).toMatchObject({ desired: 'running', maxParallelRun: 5, verbose: true });
    });

    it('launches the worker when none was running', async () => {
        const result = await makeRestartHandler()({ options: {}, arguments: {} });
        expect(result.success).toBe(true);
        expect(await holders('supervisor')).toHaveLength(1);
        expect((await readWorkerState(worker())).data?.desired).toBe('running');
    });

    it('kills a process that ignores SIGTERM after the wait, then starts the new one', async () => {
        await writeState();
        const old = await runningWorker('ignore-term');
        const startedAt = Date.now();

        const result = await makeRestartHandler({ processExitWaitMs: 300 })({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        expect(Date.now() - startedAt).toBeLessThan(10_000);
        expect(isProcessAlive(old.supervisor.pid, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(old.orchestrator.pid, { onProbeError: 'dead' })).toBe(false);
        expect((await holders('supervisor')).map((holder) => holder.pid)).not.toContain(old.supervisor.pid);
        expect(await holders('supervisor')).toHaveLength(1);
    });
});
