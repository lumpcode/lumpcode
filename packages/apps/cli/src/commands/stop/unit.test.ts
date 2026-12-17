import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isProcessAlive, success } from '@lumpcode/core';

import { createDaemonCommandTestProject } from '../../testing';
import { killFixtures, spawnWorkerProcessFixture, WORKER_PROCESS_FIXTURE } from '../../testing/workerProcessFixture';
import type { LumpExecution } from '../../types/LumpExecution';
import { CLI_VERSION } from '../../utils/cliVersion';
import { openExecutionQueue } from '../../utils/executionQueue';
import { readProcessStartId } from '../../utils/processStartId';
import { runWorkerSupervisor } from '../../utils/runWorkerSupervisor';
import { supervisorMetaPath, supervisorPidPath } from '../../utils/supervisorPaths';
import { listLiveWorkerProcessLockHolders } from '../../utils/workerLocks';
import { readWorkerState, writeWorkerState } from '../../utils/workerState';
import { removeTempTestDirs } from '../../utils';
import { command as stopCommand } from './main';

describe('stop command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    const projectName = 'stop-test-project';
    const pids: number[] = [];

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createDaemonCommandTestProject({ prefix: 'lump-stop-', projectName }));
    });

    afterEach(async () => {
        killFixtures([...pids.splice(0), ...(await holders('supervisor')).map((holder) => holder.pid), ...(await holders('orchestrator')).map((holder) => holder.pid)]);
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    const worker = () => ({ globalConfigFolderPath, projectName });
    const holders = (process: 'supervisor' | 'orchestrator') => listLiveWorkerProcessLockHolders({ ...worker(), process });
    const stop = (options: Record<string, unknown> = {}) =>
        stopCommand.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, processExitWaitMs: 2_000, executorForceStopWaitMs: 2_000, legacyWaitMs: 2_000 })({
            options,
            arguments: {},
        });
    const writeDesired = (desired: 'running' | 'stopped') =>
        writeWorkerState({ ...worker(), state: { version: 1, desired, projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });

    async function runningWorker(mode: 'stay' | 'ignore-term' = 'stay') {
        await writeDesired('running');
        const supervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker(), mode, detached: true });
        const orchestrator = await spawnWorkerProcessFixture({ process: 'orchestrator', ...worker(), mode, detached: true });
        pids.push(supervisor.pid, orchestrator.pid);
        return { supervisor, orchestrator };
    }

    function lumpExecution(id: string, dueItemId?: string): LumpExecution {
        return {
            version: 1,
            id,
            createdAt: new Date().toISOString(),
            ...(dueItemId ? { dueItemId, trigger: 'cron' as const } : { trigger: 'run' as const }),
            lumpName: 'alpha',
            discoveryBranch: 'main',
            plannedSha: 'abc',
            baseBranch: 'main',
            contextNames: [id],
            branchSuffix: id,
        };
    }

    /** An executor process holding a running/ file: a worker one (dueItemId) or a `lumpcode run` one. */
    async function executor(id: string, input: { worker: boolean; ignoreTerm?: boolean }): Promise<ChildProcess> {
        const child = input.ignoreTerm
            ? spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { detached: true, stdio: 'ignore' })
            : spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
        child.unref();
        pids.push(child.pid!);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await openExecutionQueue(worker()).enqueueClaimed(lumpExecution(id, input.worker ? `cron-g-${id}` : undefined), {
            pid: child.pid!,
            startId: (await readProcessStartId(child.pid!)) ?? 'x',
        });
        return child;
    }

    it('nothing running or no state.json: "not running", exit 0', async () => {
        const none = await stop();
        expect(none.success).toBe(true);
        expect(none.data.messages.join(' ')).toMatch(/is not running/);
        await writeDesired('stopped');
        const stopped = await stop({ json: true, force: true, all: true });
        expect(stopped.success).toBe(true);
        expect(stopped.data.messages.join(' ')).toMatch(/is not running/);
    });

    it('with no executor: stops the supervisor and the orchestrator and returns once both exited, well before a pass', async () => {
        const { supervisor, orchestrator } = await runningWorker();
        const startedAt = Date.now();

        const result = await stop({ all: true, daemonId: 'global' });

        expect(result.success).toBe(true);
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(result.data.data).toMatchObject({ status: 'stopped' });
        expect(isProcessAlive(supervisor.pid, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(orchestrator.pid, { onProbeError: 'dead' })).toBe(false);
        expect((await readWorkerState(worker())).data?.desired).toBe('stopped');
    });

    it('kills a supervisor and an orchestrator that ignore SIGTERM after the wait', async () => {
        const { supervisor, orchestrator } = await runningWorker('ignore-term');
        const result = await stopCommand.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, processExitWaitMs: 300 })({ options: {}, arguments: {} });
        expect(result.success).toBe(true);
        expect(isProcessAlive(supervisor.pid, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(orchestrator.pid, { onProbeError: 'dead' })).toBe(false);
    });

    it('a live orchestrator without supervisor is stopped', async () => {
        await writeDesired('running');
        const orchestrator = await spawnWorkerProcessFixture({ process: 'orchestrator', ...worker(), detached: true });
        pids.push(orchestrator.pid);
        const result = await stop();
        expect(result.success).toBe(true);
        expect(isProcessAlive(orchestrator.pid, { onProbeError: 'dead' })).toBe(false);
        expect(await holders('orchestrator')).toEqual([]);
    });

    it('with a running worker executor: returns at once with the draining message, and the worker exits once the executor ends', async () => {
        await writeDesired('running');
        const running = await executor('le-draining', { worker: true });
        // A real supervisor (in process), with the fixture as its orchestrator.
        const controller = new AbortController();
        const launches: number[] = [];
        const supervisorDone = runWorkerSupervisor({
            projectRoot,
            globalConfigFolderPath,
            signal: controller.signal,
            passIntervalMs: 60_000,
            watchIntervalMs: 30_000,
            processExitWaitMs: 2_000,
            launchOrchestrator: () => {
                const child = spawn(process.execPath, [WORKER_PROCESS_FIXTURE, '--process', 'orchestrator', '--globalConfigFolderPath', globalConfigFolderPath, '--projectName', projectName], { stdio: 'ignore' });
                launches.push(child.pid!);
                pids.push(child.pid!);
                return success({ pid: child.pid!, exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))) });
            },
        });
        try {
            await vi.waitFor(
                async () => {
                    expect(launches).toHaveLength(1);
                    expect((await holders('orchestrator')).map((holder) => holder.pid)).toEqual(launches);
                },
                { timeout: 10_000 },
            );
            const startedAt = Date.now();

            const result = await stop();

            expect(result.success).toBe(true);
            expect(Date.now() - startedAt).toBeLessThan(2_000);
            expect(result.data.messages.join(' ')).toMatch(/Draining: 1 executor\(s\) running, the worker .* stops when they end/);
            expect(result.data.data).toMatchObject({ status: 'draining', executors: 1 });
            expect(await holders('supervisor')).toHaveLength(1);

            await openExecutionQueue(worker()).complete('le-draining', { status: 'pushed', finishedAt: new Date().toISOString() });
            running.kill('SIGKILL');
            expect(await supervisorDone).toEqual({ success: true, data: 'drained' });
            expect(await holders('orchestrator')).toEqual([]);
            expect(await holders('supervisor')).toEqual([]);
        } finally {
            controller.abort();
            await supervisorDone;
        }
    });

    it('--force stops the worker\'s executors (one ignoring SIGTERM is killed after the wait) and leaves a lumpcode run running', async () => {
        const { supervisor } = await runningWorker();
        const polite = await executor('le-polite', { worker: true });
        const stubborn = await executor('le-stubborn', { worker: true, ignoreTerm: true });
        const run = await executor('le-manualrun', { worker: false });

        const result = await stopCommand.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, processExitWaitMs: 2_000, executorForceStopWaitMs: 500 })({
            options: { force: true },
            arguments: {},
        });

        expect(result.success).toBe(true);
        expect(result.data.messages.join(' ')).toMatch(/Stopped 2 executor\(s\) \(1 killed after the wait/);
        expect(isProcessAlive(polite.pid!, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(stubborn.pid!, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(run.pid!)).toBe(true);
        expect(isProcessAlive(supervisor.pid, { onProbeError: 'dead' })).toBe(false);
    });

    it('stops a live 0.11 supervisor and daemon and removes their files', async () => {
        const legacySupervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker(), legacy: 'supervisor', detached: true });
        const legacyDaemon = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker(), legacy: 'daemon', detached: true });
        pids.push(legacySupervisor.pid, legacyDaemon.pid);

        const result = await stop();

        expect(result.success).toBe(true);
        expect(result.data.messages.join(' ')).toContain(`0.11 supervisor (pid ${legacySupervisor.pid})`);
        expect(result.data.messages.join(' ')).toContain(`(pid ${legacyDaemon.pid})`);
        expect(isProcessAlive(legacySupervisor.pid, { onProbeError: 'dead' })).toBe(false);
        expect(isProcessAlive(legacyDaemon.pid, { onProbeError: 'dead' })).toBe(false);
        for (const file of [supervisorPidPath(worker()), supervisorMetaPath(worker())]) {
            expect(await fs.access(file).then(() => true, () => false)).toBe(false);
        }
        expect((await fs.readdir(`${globalConfigFolderPath}/daemons`)).filter((name) => name.startsWith(`${projectName}.`))).toEqual([]);
    });
});
