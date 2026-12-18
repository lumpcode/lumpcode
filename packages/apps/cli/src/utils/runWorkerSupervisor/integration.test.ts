import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isProcessAlive, success, type Logger } from '@lumpcode/core';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { killFixtures, spawnWorkerProcessFixture, WORKER_PROCESS_FIXTURE, type WorkerFixtureMode } from '../../testing/workerProcessFixture';
import type { DueItem } from '../../types/DueItem';
import { CLI_VERSION } from '../cliVersion';
import type { ProcessOwner } from '../fileQueue';
import { readLiveOrchestratorPid } from '../launchOrchestrator';
import { openDueQueue } from '../orchestratorTick';
import { readProcessStartId } from '../processStartId';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { workerQueueDirPath, workerStatePath } from '../workerPaths';
import { readWorkerState, writeWorkerState } from '../workerState';
import { runWorkerSupervisor, type OrchestratorLauncher, type RunWorkerSupervisorInput } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

describe('runWorkerSupervisor', () => {
    let project: Project;
    let worker: { globalConfigFolderPath: string; projectName: string };
    let launches: Array<{ pid: number; at: number; mode: WorkerFixtureMode; exitedAt?: number }>;
    let modes: WorkerFixtureMode[];
    let onLaunch: (() => Promise<void> | void) | undefined;
    const running: Array<{ controller: AbortController; done: Promise<unknown> }> = [];
    const extraPids: number[] = [];

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'worker-supervisor-' });
        worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
        launches = [];
        modes = [];
        onLaunch = undefined;
    });

    afterEach(async () => {
        for (const { controller, done } of running.splice(0)) {
            controller.abort();
            await done;
        }
        killFixtures([...extraPids.splice(0), ...launches.map((launch) => launch.pid)]);
        await project.cleanup();
    });

    const setDesired = (desired: 'running' | 'stopped') =>
        writeWorkerState({ ...worker, state: { version: 1, desired, projectRoot: project.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });

    /** The fixture as orchestrator: takes the orchestrator lock, in the mode the test queued (default stay). */
    const launcher: OrchestratorLauncher = () => {
        const mode = modes.shift() ?? 'stay';
        const child: ChildProcess = spawn(
            process.execPath,
            [WORKER_PROCESS_FIXTURE, '--process', 'orchestrator', '--globalConfigFolderPath', worker.globalConfigFolderPath, '--projectName', worker.projectName, '--mode', mode],
            { stdio: 'ignore' },
        );
        const launched: (typeof launches)[number] = { pid: child.pid!, at: Date.now(), mode };
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
            child.once('exit', (code, signal) => {
                launched.exitedAt = Date.now();
                resolve({ code, signal });
            }),
        );
        launches.push(launched);
        void onLaunch?.();
        return success({ pid: child.pid!, exited });
    };

    function supervise(overrides: Partial<RunWorkerSupervisorInput> = {}) {
        const controller = new AbortController();
        const done = runWorkerSupervisor({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: worker.globalConfigFolderPath,
            signal: controller.signal,
            launchOrchestrator: launcher,
            passIntervalMs: 60_000,
            backoffMs: 100,
            backoffMaxMs: 2_000,
            processExitWaitMs: 2_000,
            watchIntervalMs: 30_000,
            ...overrides,
        });
        running.push({ controller, done });
        return { controller, done };
    }

    const orchestratorHolder = () => readLiveOrchestratorPid(worker);

    /** Waits until launch `index` happened and that orchestrator holds the lock. */
    async function waitForHolder(index: number, timeout = 5_000): Promise<void> {
        await vi.waitFor(
            async () => {
                const pid = launches[index]?.pid;
                expect(pid).toBeDefined();
                expect(await orchestratorHolder()).toBe(pid);
            },
            { timeout },
        );
    }

    async function liveExecutor(id: string): Promise<{ pid: number }> {
        const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
        child.unref();
        extraPids.push(child.pid!);
        const owner = { pid: child.pid!, startId: (await readProcessStartId(child.pid!)) ?? 'x' };
        await project.queue.enqueueClaimed(project.lumpExecution({ id, lumpName: 'l', contextNames: [id], dueItemId: `cron-g-${id}`, trigger: 'cron' }), owner);
        return owner;
    }

    it('no state.json: exits at once and launches nothing', async () => {
        const { done } = supervise();
        expect(await done).toEqual({ success: true, data: 'notDesired' });
        expect(launches).toEqual([]);
    });

    it('a second supervisor exits on the process lock', async () => {
        await setDesired('running');
        supervise();
        await waitForHolder(0);
        const second = await runWorkerSupervisor({ projectRoot: project.projectRoot, globalConfigFolderPath: worker.globalConfigFolderPath, signal: new AbortController().signal, launchOrchestrator: launcher });
        expect(second).toEqual({ success: true, data: 'busy' });
        expect(launches).toHaveLength(1);
    });

    it('kill -9 of the orchestrator: it comes back within a pass', async () => {
        await setDesired('running');
        supervise();
        await waitForHolder(0);
        const killedAt = Date.now();
        process.kill(launches[0]!.pid, 'SIGKILL');
        await waitForHolder(1, 5_000);
        expect(Date.now() - killedAt).toBeLessThan(5_000);
        expect(launches).toHaveLength(2);
    });

    it('a crash-looping orchestrator comes back after growing delays, and after a long enough run the delay is back to the first one', async () => {
        await setDesired('running');
        modes = ['exit', 'exit', 'exit', 'stay'];
        // The delays the supervisor chose, from its log: wall-clock gaps also hold process start and config reads.
        const delays: number[] = [];
        const record = (line: string) => {
            const match = /relaunched in (\d+) ms/.exec(line);
            if (match) delays.push(Number(match[1]));
        };
        const logger: Logger = { error: () => undefined, warn: () => undefined, info: record, verbose: () => undefined, child: () => logger };
        supervise({ backoffMs: 200, backoffMaxMs: 5_000, healthyAfterMs: 1_500, logger });
        await waitForHolder(3, 10_000);
        expect(delays).toEqual([200, 400, 800]);
        // No relaunch comes before its delay, counted from the exit.
        launches.slice(1, 4).forEach((launch, index) => expect(launch.at - launches[index]!.exitedAt!).toBeGreaterThanOrEqual(delays[index]!));

        // Up longer than healthyAfterMs: the next crash waits the first delay again.
        await new Promise((resolve) => setTimeout(resolve, 1_700));
        process.kill(launches[3]!.pid, 'SIGKILL');
        await vi.waitFor(() => expect(launches).toHaveLength(5), { timeout: 5_000 });
        expect(delays).toEqual([200, 400, 800, 200]);
        expect(launches[4]!.at - launches[3]!.exitedAt!).toBeGreaterThanOrEqual(200);
    }, 30_000);

    it('at start, stops and awaits an orchestrator left by an earlier supervisor before its own; a running executor is untouched', async () => {
        await setDesired('running');
        const left = await spawnWorkerProcessFixture({ process: 'orchestrator', ...worker, mode: 'ignore-term', detached: true });
        extraPids.push(left.pid);
        const executor = await liveExecutor('le-running00000000');
        const runningBefore = await fs.readdir(`${worker.globalConfigFolderPath}/workers/${EXECUTOR_TEST_PROJECT}/queues/execution/running`);
        let leftAliveAtLaunch: boolean | undefined;
        onLaunch = () => {
            leftAliveAtLaunch ??= isProcessAlive(left.pid, { onProbeError: 'dead' });
        };

        supervise({ processExitWaitMs: 500 });
        await waitForHolder(0, 10_000);

        expect(leftAliveAtLaunch).toBe(false);
        expect(isProcessAlive(executor.pid)).toBe(true);
        expect(await fs.readdir(`${worker.globalConfigFolderPath}/workers/${EXECUTOR_TEST_PROJECT}/queues/execution/running`)).toEqual(runningBefore);
    });

    it('recovers both queues\' orphans before the orchestrator starts', async () => {
        await setDesired('running');
        const dueQueue = openDueQueue(worker);
        const due: DueItem = { version: 1, id: 'cron-g-20261216T100000Z-0', createdAt: new Date().toISOString(), trigger: 'cron', dueAt: '2026-12-16T10:00:00.000Z', groupId: 'g', lumpName: 'l', cyclePosition: 0 };
        await dueQueue.enqueueClaimed(due, DEAD);
        await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-orphan000000000', lumpName: 'l', contextNames: ['c'], dueItemId: 'cron-other', trigger: 'cron' }), DEAD);
        let seenAtLaunch: { dueQueued: string[]; executionDone: Array<string | undefined> } | undefined;
        onLaunch = async () => {
            seenAtLaunch ??= {
                dueQueued: (await dueQueue.list('queued')).map(({ item }) => item.id),
                executionDone: (await project.queue.list('done')).map(({ item }) => item.result?.status),
            };
        };
        supervise();
        await vi.waitFor(() => expect(seenAtLaunch).toBeDefined());
        expect(seenAtLaunch).toEqual({ dueQueued: [due.id], executionDone: ['orphaned'] });
        expect(await dueQueue.list('running')).toEqual([]);
    });

    it('desired stopped with a live worker executor keeps the orchestrator, then stops it and exits within seconds of the executor\'s end', async () => {
        await setDesired('running');
        const executor = await liveExecutor('le-draining0000000');
        const { done } = supervise();
        await waitForHolder(0);

        await setDesired('stopped');
        await new Promise((resolve) => setTimeout(resolve, 700));
        expect(await orchestratorHolder()).toBe(launches[0]!.pid);
        expect(await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })).toHaveLength(1);

        // The executor ends: it completes its file, then exits.
        const endedAt = Date.now();
        await project.queue.complete('le-draining0000000', { status: 'pushed', finishedAt: new Date().toISOString() });
        process.kill(executor.pid, 'SIGKILL');
        expect(await done).toEqual({ success: true, data: 'drained' });
        expect(Date.now() - endedAt).toBeLessThan(5_000);
        expect(await orchestratorHolder()).toBeUndefined();
        expect(isProcessAlive(launches[0]!.pid, { onProbeError: 'dead' })).toBe(false);
        expect((await readWorkerState(worker)).data?.desired).toBe('stopped');
        expect(launches).toHaveLength(1);
    });

    it('desired set back to running during the drain: it goes on', async () => {
        await setDesired('running');
        const executor = await liveExecutor('le-draining0000001');
        const { done } = supervise();
        await waitForHolder(0);
        await setDesired('stopped');
        await new Promise((resolve) => setTimeout(resolve, 300));
        await setDesired('running');

        await project.queue.complete('le-draining0000001', { status: 'pushed', finishedAt: new Date().toISOString() });
        process.kill(executor.pid, 'SIGKILL');
        const outcome = await Promise.race([done, new Promise((resolve) => setTimeout(() => resolve('still running'), 1_500))]);
        expect(outcome).toBe('still running');
        expect(await orchestratorHolder()).toBe(launches[0]!.pid);
    });

    /** A logger that runs `onInfo` on each info line (to act at a precise point of the supervisor's run). */
    const hookLogger = (onInfo: (message: string) => void) => {
        const logger = { error: () => undefined, warn: () => undefined, verbose: () => undefined, info: onInfo, child: () => logger };
        return logger;
    };
    /** What `start` writes, synchronously, so it lands exactly where the hook runs. */
    const startNow = () =>
        writeFileSync(
            workerStatePath(worker),
            JSON.stringify({ version: 1, desired: 'running', projectRoot: project.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION }),
        );

    /** Drains: desired stopped while an executor runs, then the executor ends (which wakes the supervisor). */
    async function drainOnce(id: string): Promise<void> {
        const executor = await liveExecutor(id);
        await setDesired('stopped');
        await project.queue.complete(id, { status: 'pushed', finishedAt: new Date().toISOString() });
        process.kill(executor.pid, 'SIGKILL');
    }

    it('a start while the drain stops the orchestrator: the supervisor stays and relaunches it', async () => {
        await setDesired('running');
        let started = false;
        const logger = hookLogger((message) => {
            // The drain ended and the supervisor is stopping its orchestrator: the start lands now.
            if (!started && message.includes('stopping the orchestrator')) {
                started = true;
                startNow();
            }
        });
        const { done } = supervise({ logger, processExitWaitMs: 1_000, entryScript: WORKER_PROCESS_FIXTURE });
        await waitForHolder(0, 15_000);
        await drainOnce('le-drainstart00000');

        await waitForHolder(1, 15_000);
        expect(started).toBe(true);
        const outcome = await Promise.race([done, new Promise((resolve) => setTimeout(() => resolve('still running'), 300))]);
        expect(outcome).toBe('still running');
        expect(isProcessAlive(launches[0]!.pid, { onProbeError: 'dead' })).toBe(false);
    }, 40_000);

    it('a start between its last read and the release of its lock: a new supervisor is launched', async () => {
        await setDesired('running');
        // The start lands at the last moment the supervisor can still be seen alive: after its
        // last read of desired, before its lock is released.
        const logger = hookLogger((message) => {
            if (message.includes('supervisor stopped')) startNow();
        });
        const { done } = supervise({ logger, entryScript: WORKER_PROCESS_FIXTURE });
        await waitForHolder(0, 15_000);
        await drainOnce('le-drainlate000000');
        expect(await done).toEqual({ success: true, data: 'drained' });

        await vi.waitFor(
            async () => {
                const [holder] = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
                expect(holder).toBeDefined();
                extraPids.push(holder!.pid);
            },
            { timeout: 15_000 },
        );
    }, 40_000);

    it('runs logRetention once per retention interval, not on every pass', async () => {
        await setDesired('running');
        const doneDir = path.join(workerQueueDirPath({ ...worker, queue: 'execution' }), 'done');
        await fs.mkdir(doneDir, { recursive: true });
        const writeOld = async (name: string) => {
            const file = path.join(doneDir, name);
            await fs.writeFile(file, '{}');
            const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            await fs.utimes(file, old, old);
            return file;
        };
        const first = await writeOld('le-old1.json');
        supervise({ passIntervalMs: 50, retentionIntervalMs: 60_000 });
        await vi.waitFor(() => expect(fs.access(first)).rejects.toThrow());
        // Many passes later, within the interval: an old file written meanwhile is still there.
        const second = await writeOld('le-old2.json');
        await new Promise((resolve) => setTimeout(resolve, 600));
        await expect(fs.access(second)).resolves.toBeUndefined();
    });

    it('SIGTERM to the supervisor stops its orchestrator and leaves desired running', async () => {
        await setDesired('running');
        const before = await fs.readFile(workerStatePath(worker), 'utf8');
        const { controller, done } = supervise();
        await waitForHolder(0);
        controller.abort();
        expect(await done).toEqual({ success: true, data: 'signal' });
        expect(await orchestratorHolder()).toBeUndefined();
        expect(isProcessAlive(launches[0]!.pid, { onProbeError: 'dead' })).toBe(false);
        expect(await fs.readFile(workerStatePath(worker), 'utf8')).toBe(before);
        expect(await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })).toEqual([]);
    });

    it('an orchestrator that ignores SIGTERM is killed after the wait', async () => {
        await setDesired('running');
        modes = ['ignore-term'];
        const { controller, done } = supervise({ processExitWaitMs: 300 });
        await waitForHolder(0);
        const stoppingAt = Date.now();
        controller.abort();
        await done;
        expect(Date.now() - stoppingAt).toBeLessThan(3_000);
        expect(isProcessAlive(launches[0]!.pid, { onProbeError: 'dead' })).toBe(false);
    });
});
