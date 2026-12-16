import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import type { LumpExecution } from '../../types/LumpExecution';
import type { ProcessOwner } from '../fileQueue';
import { CLI_VERSION } from '../cliVersion';
import { readProcessStartId, UNKNOWN_START_ID } from '../processStartId';
import { writeWorkerState } from '../workerState';
import { countWorkerRunningLumpExecutions, runDispatcherLoop, type DispatcherLoop, type ExecutorStarter } from './main';

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

describe('runDispatcherLoop', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;
    let live: ProcessOwner;
    let loop: DispatcherLoop | undefined;
    let started: string[];
    let exits: Map<string, (code: number) => void>;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'orchestrator-dispatcher-' });
        live = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
        started = [];
        exits = new Map();
    });

    afterEach(async () => {
        await loop?.stop();
        loop = undefined;
        await project.cleanup();
    });

    /** A fake executor: records the id, claims the file when `claim` is true, exits when told. */
    function starter(claim: boolean): ExecutorStarter {
        return ({ lumpExecutionId }) => {
            started.push(lumpExecutionId);
            if (claim) void project.queue.claim(lumpExecutionId, live);
            return { pid: 4242, exited: new Promise((resolve) => exits.set(lumpExecutionId, resolve)) };
        };
    }

    function worker(id: string, createdAt: string, contextName = id): LumpExecution {
        return project.lumpExecution({ id, lumpName: 'lump', contextNames: [contextName], dueItemId: `cron-g-${id}`, trigger: 'cron', createdAt });
    }

    function start(input: {
        maxParallelRun: number;
        claim?: boolean;
        killLeftovers?: Parameters<typeof runDispatcherLoop>[0]['killLeftovers'];
        startFailureBackoffMs?: number;
        maxStartFailures?: number;
    }) {
        loop = runDispatcherLoop({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            executionQueue: project.queue,
            maxParallelRun: input.maxParallelRun,
            logger: createSpyLogger(),
            startExecutor: starter(input.claim ?? true),
            ...(input.killLeftovers ? { killLeftovers: input.killLeftovers } : {}),
            startFailureBackoffMs: input.startFailureBackoffMs ?? 50,
            ...(input.maxStartFailures !== undefined ? { maxStartFailures: input.maxStartFailures } : {}),
        });
        return loop;
    }

    it('starts executors FIFO by creation, up to maxParallelRun, and the next one when an executor ends', async () => {
        await project.queue.enqueue(worker('le-third00000000000', '2026-12-13T10:00:03.000Z'));
        await project.queue.enqueue(worker('le-first00000000000', '2026-12-13T10:00:01.000Z'));
        await project.queue.enqueue(worker('le-second0000000000', '2026-12-13T10:00:02.000Z'));
        const dispatcher = start({ maxParallelRun: 2 });

        await vi.waitFor(() => expect(started).toEqual(['le-first00000000000', 'le-second0000000000']));
        await vi.waitFor(async () => expect((await countWorkerRunningLumpExecutions(project.queue)).count).toBe(2));
        dispatcher.wake();
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(started).toHaveLength(2);

        await project.queue.complete('le-first00000000000', { status: 'pushed', finishedAt: new Date().toISOString() });
        exits.get('le-first00000000000')!(0);
        await vi.waitFor(() => expect(started).toEqual(['le-first00000000000', 'le-second0000000000', 'le-third00000000000']));
    });

    it('counts an executor whose start id could not be read when it claimed (UNKNOWN_START_ID) while it lives', async () => {
        // On macOS, a `ps` that times out at the executor's start records the owner as 'x'.
        await project.queue.enqueueClaimed(worker('le-unknownstart000', '2026-12-13T10:00:00.000Z'), { pid: process.pid, startId: UNKNOWN_START_ID });
        expect((await countWorkerRunningLumpExecutions(project.queue)).count).toBe(1);
    });

    it('does not count a lumpcode run LumpExecution (no dueItemId) in running/', async () => {
        await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-manualrun000000', lumpName: 'lump', contextNames: ['manual'] }), live);
        await project.queue.enqueue(worker('le-worker000000000', '2026-12-13T10:00:01.000Z'));
        expect((await countWorkerRunningLumpExecutions(project.queue)).count).toBe(0);
        start({ maxParallelRun: 1 });
        await vi.waitFor(() => expect(started).toEqual(['le-worker000000000']));
    });

    it('never starts a LumpExecution already claimed, even when a pass still lists it in queued/', async () => {
        // A claim between the pass's read of queued/ and its read of running/ shows the file in both:
        // the same state, held on disk. It counts as running and gets no second executor.
        const claimed = worker('le-claimed00000000', '2026-12-13T10:00:01.000Z');
        await project.queue.enqueueClaimed(claimed, live);
        await project.queue.enqueue(claimed);
        await project.queue.enqueue(worker('le-next000000000000', '2026-12-13T10:00:02.000Z'));
        const dispatcher = start({ maxParallelRun: 3 });
        await vi.waitFor(() => expect(started).toEqual(['le-next000000000000']));
        for (let i = 0; i < 3; i++) dispatcher.wake();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(started).toEqual(['le-next000000000000']);
    });

    it('counts a started executor that has not claimed its file yet', async () => {
        await project.queue.enqueue(worker('le-first00000000000', '2026-12-13T10:00:01.000Z'));
        await project.queue.enqueue(worker('le-second0000000000', '2026-12-13T10:00:02.000Z'));
        const dispatcher = start({ maxParallelRun: 1, claim: false });
        await vi.waitFor(() => expect(started).toEqual(['le-first00000000000']));
        for (let i = 0; i < 3; i++) dispatcher.wake();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(started).toEqual(['le-first00000000000']);

        // The executor died before claiming: its exit frees the place, which the next file takes
        // while the first one waits its backoff.
        exits.get('le-first00000000000')!(1);
        await vi.waitFor(() => expect(started).toEqual(['le-first00000000000', 'le-second0000000000']));
    });

    it('an executor that keeps exiting before claiming is started again after a backoff, then its LumpExecution fails', async () => {
        await project.queue.enqueue(worker('le-broken000000000', '2026-12-13T10:00:01.000Z'));
        start({ maxParallelRun: 1, claim: false, startFailureBackoffMs: 100, maxStartFailures: 3 });
        for (let attempt = 1; attempt <= 3; attempt++) {
            await vi.waitFor(() => expect(started).toHaveLength(attempt));
            const exitedAt = Date.now();
            exits.get('le-broken000000000')!(1);
            if (attempt < 3) {
                await vi.waitFor(() => expect(started).toHaveLength(attempt + 1));
                // The backoff doubles: 100 ms, then 200 ms.
                expect(Date.now() - exitedAt).toBeGreaterThanOrEqual(100 * 2 ** (attempt - 1) - 20);
            }
        }
        await vi.waitFor(async () =>
            expect((await project.queue.list('done')).map(({ item }) => [item.id, item.result?.status])).toEqual([['le-broken000000000', 'failed']]),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(started).toHaveLength(3);
    });

    it('recovers a dead owner running/ file as orphaned after killExecutionLeftovers', async () => {
        const leftovers = { worktreePath: `${project.projectRoot}/.lumpcode/worktrees/lump/lump/dead`, calls: [] };
        await project.queue.enqueueClaimed({ ...worker('le-dead00000000000', '2026-12-13T10:00:01.000Z', 'dead'), leftovers }, DEAD);
        const order: string[] = [];
        const killLeftovers = vi.fn(async (input: { lumpExecutionId: string }) => {
            order.push(`kill ${input.lumpExecutionId}`);
            expect((await project.queue.list('done')).map(({ item }) => item.id)).toEqual([]);
        });
        start({ maxParallelRun: 1, killLeftovers });

        await vi.waitFor(async () => expect((await project.queue.list('done')).map(({ item }) => [item.id, item.result?.status])).toEqual([['le-dead00000000000', 'orphaned']]));
        expect(killLeftovers).toHaveBeenCalledWith(expect.objectContaining({ lumpExecutionId: 'le-dead00000000000', leftovers }));
        expect(order).toEqual(['kill le-dead00000000000']);
        expect(await project.queue.list('running')).toEqual([]);
    });

    const setDesired = (desired: 'running' | 'stopped') =>
        writeWorkerState({
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            state: { version: 1, desired, projectRoot: project.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION },
        });

    it('desired stopped starts no executor; running again starts the queued one', async () => {
        await setDesired('stopped');
        await project.queue.enqueue(worker('le-waiting00000000', '2026-12-13T10:00:01.000Z'));
        const dispatcher = start({ maxParallelRun: 2 });
        for (let i = 0; i < 3; i++) dispatcher.wake();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(started).toEqual([]);

        await setDesired('running');
        dispatcher.wake();
        await vi.waitFor(() => expect(started).toEqual(['le-waiting00000000']));
    });

    it('a missing state.json reads as running: the queued one starts', async () => {
        await project.queue.enqueue(worker('le-nostate00000000', '2026-12-13T10:00:01.000Z'));
        start({ maxParallelRun: 1 });
        await vi.waitFor(() => expect(started).toEqual(['le-nostate00000000']));
    });
});
