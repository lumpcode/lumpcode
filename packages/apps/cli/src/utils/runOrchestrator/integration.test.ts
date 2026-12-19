import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { failure } from '@lumpcode/core';

import { EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { contextsLumpConfig, createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { discoverBranch } from '../discoverBranch';
import { execGit } from '../execGit';
import type { ProcessOwner } from '../fileQueue';
import { readLiveOrchestratorPid } from '../launchOrchestrator';
import type { OrchestratorStatus } from '../orchestratorStatus';
import { readProcessStartId } from '../processStartId';
import { CLI_VERSION } from '../cliVersion';
import { orchestratorStatusPath, workerLocksDirPath } from '../workerPaths';
import { writeWorkerState } from '../workerState';
import { runOrchestrator, type RunOrchestratorInput } from './main';

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

describe('runOrchestrator', () => {
    let project: OrchestratorProject;
    const running: Array<{ controller: AbortController; done: ReturnType<typeof runOrchestrator> }> = [];

    beforeEach(async () => {
        project = await createOrchestratorProject({ prefix: 'run-orchestrator-', localJson: { maxParallelRun: 3 } });
        // A cron that does not fire during the test: the due items are written by the test.
        await project.group('g', { discoveryBranch: 'main', cron: '0 0 1 1 *' });
    });

    afterEach(async () => {
        for (const { controller, done } of running.splice(0)) {
            controller.abort();
            await done;
        }
        await project.cleanup();
    });

    function start(overrides: Partial<RunOrchestratorInput> = {}) {
        const controller = new AbortController();
        const live: ProcessOwner = { pid: process.pid, startId: 'pending' };
        const done = runOrchestrator({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            signal: controller.signal,
            tickIntervalMs: 60_000,
            readyDelayMs: 10_000,
            watchIntervalMs: 200,
            runBranchDiscovery: (input) => discoverBranch({ ...input, slotWaitTimeoutMs: 30_000 }),
            // Executors claim their file and stay running: every planned context stays reserved.
            startExecutor: ({ lumpExecutionId }) => {
                void readProcessStartId(process.pid).then((startId) => project.queue.claim(lumpExecutionId, { ...live, startId: startId ?? 'x' }));
                return { pid: process.pid, exited: new Promise(() => undefined) };
            },
            ...overrides,
        });
        running.push({ controller, done });
        return { controller, done };
    }

    const lockHolder = () => readLiveOrchestratorPid({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });

    it('a second orchestrator exits on the process lock', async () => {
        start();
        await vi.waitFor(async () => expect(await lockHolder()).toBe(process.pid));
        const second = await runOrchestrator({ projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath, signal: new AbortController().signal });
        expect(second.success).toBe(false);
        expect(second.data).toContain('Another orchestrator is running');
    });

    it('after kill -9 mid-batch, a restart re-queues and replans the batch: no due item lost, no context with two LumpExecutions', async () => {
        await project.lump('a', contextsLumpConfig({ contexts: [['a1', 1], ['a2', 2], ['a3', 3]] }));
        // What a killed orchestrator leaves: its process lock file, due items claimed by its planner,
        // and one of them already written as a LumpExecution before the due item completed.
        const lockDir = workerLocksDirPath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, name: 'orchestrator' });
        await fs.mkdir(lockDir, { recursive: true });
        await fs.writeFile(path.join(lockDir, `${DEAD.pid}.${DEAD.startId}.dead0token.lock`), '{}');
        const items = [0, 1, 2].map((cyclePosition) => project.dueItem({ lumpName: 'a', cyclePosition }));
        for (const item of items) await project.dueQueue.enqueueClaimed(item, DEAD);
        await project.queue.enqueue(project.lumpExecution({ id: 'le-halfplanned00000', lumpName: 'a', contextNames: ['a1'], dueItemId: items[0]!.id, trigger: 'cron' }));

        start();
        await vi.waitFor(async () => expect((await project.dueQueue.list('done')).length).toBe(3), { timeout: 30_000 });

        expect(await project.dueQueue.list('queued')).toEqual([]);
        expect(await project.dueQueue.list('running')).toEqual([]);
        // By id: an executor claiming its file between two folder reads shows it in both.
        const executions = new Map(
            [...(await project.queue.list('queued')), ...(await project.queue.list('running')), ...(await project.queue.list('done'))].map(({ item }) => [item.id, item]),
        );
        expect(executions.size).toBe(3);
        expect([...executions.values()].flatMap((item) => item.contextNames).sort()).toEqual(['a1', 'a2', 'a3']);
        const done = Object.fromEntries((await project.dueQueue.list('done')).map(({ item }) => [item.id, item.result]));
        expect(done[items[0]!.id]).toMatchObject({ status: 'planned', lumpExecutionId: 'le-halfplanned00000' });
        expect(done[items[1]!.id]).toMatchObject({ status: 'planned' });
        expect(done[items[2]!.id]).toMatchObject({ status: 'planned' });
        expect(await lockHolder()).toBe(process.pid);

        const status = JSON.parse(
            await fs.readFile(orchestratorStatusPath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8'),
        ) as OrchestratorStatus;
        expect(status).toMatchObject({ version: 1, watchedBranches: [{ branch: 'main', remoteSha: project.remoteSha('main') }] });
        expect(status.groups).toEqual([expect.objectContaining({ id: 'g', state: 'ok', cron: { expression: '0 0 1 1 *', timezone: 'UTC' } })]);
        expect(status.discoveryWorktreeSlots[0]).toMatchObject({ index: 0, branch: 'main', held: false });
    });

    it('stops on abort and releases the process lock', async () => {
        const { controller, done } = start();
        await vi.waitFor(async () => expect(await lockHolder()).toBe(process.pid));
        controller.abort();
        expect((await done).success).toBe(true);
        expect(await lockHolder()).toBeUndefined();
    });

    it('signals an in-flight branch discovery child on abort and waits for it before exiting', async () => {
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
        await project.dueQueue.enqueue(project.dueItem({ lumpName: 'a' }));
        let started: () => void = () => undefined;
        const childStarted = new Promise<void>((resolve) => (started = resolve));
        let release: () => void = () => undefined;
        const childReleased = new Promise<void>((resolve) => (release = resolve));
        let childSignal: AbortSignal | undefined;
        let childDone = false;
        const { controller, done } = start({
            runBranchDiscovery: async (input) => {
                childSignal = input.signal;
                started();
                await childReleased;
                childDone = true;
                return failure('stopped');
            },
        });
        await childStarted;
        controller.abort();
        await vi.waitFor(() => expect(childSignal?.aborted).toBe(true));
        const exitedWhileChildRuns = await Promise.race([
            done.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
        ]);
        expect(exitedWhileChildRuns).toBe(false);
        release();
        expect((await done).success).toBe(true);
        expect(childDone).toBe(true);
    });

    it.each(['at start', 'in a tick'] as const)('stops within seconds while a git network call hangs %s', async (when) => {
        const script = path.join(project.projectRoot, '..', `hung-upload-pack-${process.pid}.sh`);
        await fs.writeFile(script, '#!/bin/sh\nsleep 60\n', { mode: 0o755 });
        const hangRemote = () => execGit(`config remote.origin.uploadpack ${script}`, project.projectRoot);
        try {
            if (when === 'at start') hangRemote();
            let ticks = 0;
            const { controller, done } = start({ tickIntervalMs: 200, onTick: () => void ticks++ });
            await vi.waitFor(async () => expect(await lockHolder()).toBe(process.pid));
            if (when === 'in a tick') {
                await vi.waitFor(() => expect(ticks).toBeGreaterThan(0), { timeout: 30_000 });
                hangRemote();
            }
            await new Promise((resolve) => setTimeout(resolve, 800));
            const stoppingAt = Date.now();
            controller.abort();
            expect((await done).success).toBe(true);
            expect(Date.now() - stoppingAt).toBeLessThan(5_000);
            expect(await lockHolder()).toBeUndefined();
        } finally {
            await fs.rm(script, { force: true });
        }
    });
});

describe('runOrchestrator capacity (state.json at start)', () => {
    let project: OrchestratorProject;
    let started: string[];
    const running: Array<{ controller: AbortController; done: ReturnType<typeof runOrchestrator> }> = [];

    beforeEach(async () => {
        project = await createOrchestratorProject({ prefix: 'run-orchestrator-capacity-', localJson: { maxParallelRun: 1 } });
        await project.group('g', { discoveryBranch: 'main', cron: '0 0 1 1 *' });
        await project.lump('a', contextsLumpConfig({ contexts: [['a1', 1], ['a2', 2], ['a3', 3], ['a4', 4]] }));
        for (const cyclePosition of [0, 1, 2, 3]) await project.dueQueue.enqueue(project.dueItem({ lumpName: 'a', cyclePosition }));
        started = [];
    });

    afterEach(async () => {
        for (const { controller, done } of running.splice(0)) {
            controller.abort();
            await done;
        }
        await project.cleanup();
    });

    function start() {
        const controller = new AbortController();
        const done = runOrchestrator({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            signal: controller.signal,
            tickIntervalMs: 60_000,
            readyDelayMs: 10_000,
            watchIntervalMs: 200,
            runBranchDiscovery: (input) => discoverBranch({ ...input, slotWaitTimeoutMs: 30_000 }),
            startExecutor: ({ lumpExecutionId }) => {
                started.push(lumpExecutionId);
                void readProcessStartId(process.pid).then((startId) => project.queue.claim(lumpExecutionId, { pid: process.pid, startId: startId ?? 'x' }));
                return { pid: process.pid, exited: new Promise(() => undefined) };
            },
        });
        running.push({ controller, done });
    }

    const slotCount = async () => {
        const raw = await fs.readFile(orchestratorStatusPath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8').catch(() => '{}');
        return ((JSON.parse(raw) as Partial<OrchestratorStatus>).discoveryWorktreeSlots ?? []).length;
    };

    it.each([
        ['state.json maxParallelRun 3 over local.json 1', 3],
        ['no state.json: local.json\'s 1', 1],
    ] as const)('%s: that many executors start and that many discovery slots are in the pool', async (_label, expected) => {
        if (expected === 3) {
            await writeWorkerState({
                globalConfigFolderPath: project.globalConfigFolderPath,
                projectName: EXECUTOR_TEST_PROJECT,
                state: { version: 1, desired: 'running', projectRoot: project.projectRoot, maxParallelRun: 3, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION },
            });
        }
        start();
        await vi.waitFor(() => expect(started).toHaveLength(expected), { timeout: 30_000 });
        await vi.waitFor(async () => expect(await slotCount()).toBe(expected), { timeout: 10_000 });
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(started).toHaveLength(expected);
    }, 60_000);
});
