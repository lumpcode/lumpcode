import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** When set, the next `cancelQueued` of that id loses the race: an executor claims the file first. */
const claimRace = vi.hoisted(() => ({ next: undefined as { id: string; owner: { pid: number; startId: string } } | undefined }));
vi.mock('../../utils/executionQueue', async (importOriginal) => {
    const original = await importOriginal<typeof import('../../utils/executionQueue')>();
    return {
        ...original,
        openExecutionQueue: (input: Parameters<typeof original.openExecutionQueue>[0]) => {
            const queue = original.openExecutionQueue(input);
            return {
                ...queue,
                async cancelQueued(id: string, result: Parameters<typeof queue.cancelQueued>[1]) {
                    const race = claimRace.next;
                    if (race?.id === id) {
                        claimRace.next = undefined;
                        await queue.claim(id, race.owner);
                    }
                    return queue.cancelQueued(id, result);
                },
            };
        },
    };
});

import { isProcessAlive, type Logger } from '@lumpcode/core';

import { createWorkerCommandTestProject } from '../../testing';
import { killFixtures } from '../../testing/workerProcessFixture';
import { fixtureDueItem, fixtureLumpExecution } from '../../testing/workerQueueFixtures';
import { openDueQueue, openExecutionQueue, removeTempTestDirs } from '../../utils';
import { recoverExecutionOrphans } from '../../utils/lumpExecutionPlanning';
import { readProcessStartId } from '../../utils/processStartId';
import { command, STOP_FOR_GOOD_MESSAGE } from './main';

describe('cancel command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    const projectName = 'cancel-project';
    const pids: number[] = [];

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-cancel-', projectName }));
    });

    afterEach(async () => {
        killFixtures(pids.splice(0));
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    const worker = () => ({ globalConfigFolderPath, projectName });
    const cancel = (args: { id?: string }, options: Record<string, unknown> = {}) =>
        command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, forceWaitMs: 500 })({ options, arguments: args });

    /** A fixture executor: records SIGTERM in its exit, or ignores it. */
    async function runningExecutor(id: string, input: { ignoreTerm?: boolean; lumpName?: string } = {}): Promise<ChildProcess> {
        const script = input.ignoreTerm ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" : 'setInterval(() => {}, 1000)';
        const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
        pids.push(child.pid!);
        await new Promise((resolve) => setTimeout(resolve, 150));
        await openExecutionQueue(worker()).enqueueClaimed(fixtureLumpExecution(id, { worker: true, ...(input.lumpName ? { lumpName: input.lumpName } : {}) }), {
            pid: child.pid!,
            startId: (await readProcessStartId(child.pid!)) ?? 'x',
        });
        return child;
    }
    const exitSignal = (child: ChildProcess) => new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)));

    it('a queued LumpExecution goes to done/ cancelled and frees its contexts', async () => {
        const queue = openExecutionQueue(worker());
        await queue.enqueue(fixtureLumpExecution('le-queued00000001', { worker: true }));

        const result = await cancel({ id: 'le-queued00000001' });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled).toEqual([expect.objectContaining({ id: 'le-queued00000001', kind: 'lumpExecution', outcome: 'cancelled' })]);
        expect(result.data.messages.join(' ')).toContain('its contexts are free');
        expect(await queue.list('queued')).toEqual([]);
        expect((await queue.list('done'))[0]!.item.result).toMatchObject({ status: 'cancelled' });
        expect(result.data.messages.at(-1)).toBe(STOP_FOR_GOOD_MESSAGE);
        expect(STOP_FOR_GOOD_MESSAGE).toContain('context-status --setToFinished');
    });

    it('a running LumpExecution gets SIGTERM', async () => {
        const executor = await runningExecutor('le-running0000001');
        const exited = exitSignal(executor);

        const result = await cancel({ id: 'le-running0000001' });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled[0]).toMatchObject({ outcome: 'signalled' });
        expect(result.data.messages[0]).toContain(`pid ${executor.pid}`);
        expect(await exited).toBe('SIGTERM');
    });

    it('a queued LumpExecution an executor claims while cancel runs is cancelled as a running one (SIGTERM)', async () => {
        const queue = openExecutionQueue(worker());
        await queue.enqueue(fixtureLumpExecution('le-raced00000001', { worker: true }));
        const executor = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        pids.push(executor.pid!);
        await new Promise((resolve) => setTimeout(resolve, 150));
        const exited = exitSignal(executor);
        claimRace.next = { id: 'le-raced00000001', owner: { pid: executor.pid!, startId: (await readProcessStartId(executor.pid!)) ?? 'x' } };

        const result = await cancel({}, { lumpName: 'alpha' });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled).toEqual([expect.objectContaining({ id: 'le-raced00000001', outcome: 'signalled' })]);
        expect(await exited).toBe('SIGTERM');
    });

    it('a LumpExecution whose executor died, while the worker cleans it up, is never signalled: the owner is then the supervisor or the orchestrator', async () => {
        const queue = openExecutionQueue(worker());
        await queue.enqueueClaimed(fixtureLumpExecution('le-orphan00000001', { worker: true }), { pid: 999_999, startId: 'dead' });
        // This process plays the orchestrator: it adopts the orphan and is still cleaning up.
        let finishRecovery: () => void = () => undefined;
        const adopted = new Promise<void>((resolveAdopted) => {
            void queue.recoverOrphans(() => {
                resolveAdopted();
                return new Promise((resolve) => (finishRecovery = () => resolve({ requeue: true })));
            });
        });
        await adopted;
        const signalled: Array<string | number | undefined> = [];
        const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
            if (pid === process.pid) {
                signalled.push(signal);
                return true;
            }
            return true;
        });
        try {
            const result = await cancel({ id: 'le-orphan00000001' }, { force: true });

            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.data?.cancelled[0]).toMatchObject({ outcome: 'gone' });
            expect(result.data.messages[0]).toContain('the worker is cleaning it up and ends it as orphaned');
            expect(signalled).toEqual([]);
        } finally {
            kill.mockRestore();
            finishRecovery();
        }
    });

    it('--force sends SIGKILL to an executor that does not stop', async () => {
        const executor = await runningExecutor('le-stubborn000001', { ignoreTerm: true });
        const exited = exitSignal(executor);

        const result = await cancel({ id: 'le-stubborn000001' }, { force: true });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled[0]).toMatchObject({ outcome: 'killed' });
        expect(await exited).toBe('SIGKILL');
        expect(isProcessAlive(executor.pid!, { onProbeError: 'dead' })).toBe(false);
    });

    it('--force then stops the killed executor\'s agents and ends its LumpExecution cancelled, without waiting for the worker', async () => {
        const executor = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
        // The agent the executor started: its own process group, recorded in leftovers.
        const agent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
        pids.push(executor.pid!, agent.pid!);
        await new Promise((resolve) => setTimeout(resolve, 150));
        const queue = openExecutionQueue(worker());
        await queue.enqueueClaimed(
            {
                ...fixtureLumpExecution('le-withagent00001', { worker: true }),
                leftovers: {
                    worktreePath: path.join(projectRoot, '.lumpcode', 'worktrees', 'lump', 'gone'),
                    calls: [{ pgid: agent.pid!, startId: (await readProcessStartId(agent.pid!)) ?? 'x' }],
                },
            },
            { pid: executor.pid!, startId: (await readProcessStartId(executor.pid!)) ?? 'x' },
        );
        const agentExited = exitSignal(agent);

        const result = await cancel({ id: 'le-withagent00001' }, { force: true });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled[0]).toMatchObject({ outcome: 'killed' });
        expect(await agentExited).toBe('SIGKILL');
        expect(await queue.list('running')).toEqual([]);
        expect((await queue.list('done'))[0]!.item.result).toMatchObject({ status: 'cancelled' });
    });

    it('an executor that dies after cancel ends cancelled, whichever process recovers it (the worker\'s dispatcher here)', async () => {
        // Cancel signals E; E dies without completing its file; the worker, not cancel, recovers it.
        const executor = await runningExecutor('le-diesoncancel01');
        const exited = exitSignal(executor);
        const queue = openExecutionQueue(worker());

        const result = await cancel({ id: 'le-diesoncancel01' });
        expect(result.success).toBe(true);
        expect(await exited).toBe('SIGTERM');
        const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;
        await recoverExecutionOrphans({
            queue,
            projectRoot,
            gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'worker', lockMode: 'wait', projectName, logger },
            logger,
        });

        expect(await queue.list('running')).toEqual([]);
        expect((await queue.list('done'))[0]!.item.result).toMatchObject({ status: 'cancelled' });
    });

    it('a unique prefix is enough; an ambiguous one fails naming the matches; an unknown id fails', async () => {
        const queue = openExecutionQueue(worker());
        await queue.enqueue(fixtureLumpExecution('le-abc0000000001', { worker: true }));
        await queue.enqueue(fixtureLumpExecution('le-abd0000000001', { worker: true }));

        const ambiguous = await cancel({ id: 'le-ab' });
        expect(ambiguous.success).toBe(false);
        if (ambiguous.success) throw new Error('unreachable');
        expect(ambiguous.data.messages[0]).toContain('le-abc0000000001, le-abd0000000001');

        const unique = await cancel({ id: 'le-abc' });
        expect(unique.success).toBe(true);
        expect((await queue.list('queued')).map((entry) => entry.item.id)).toEqual(['le-abd0000000001']);

        const unknown = await cancel({ id: 'le-zzz' });
        expect(unknown.success).toBe(false);
    });

    it('a queued due item is cancelled; a running one (being planned) is refused', async () => {
        const due = openDueQueue(worker());
        await due.enqueue(fixtureDueItem('cron-g-20261216T100000Z-0', { dueAt: '2026-12-16T10:00:00.000Z' }));
        await due.enqueueClaimed(fixtureDueItem('cron-g-20261216T100000Z-1', { dueAt: '2026-12-16T10:00:00.000Z', cyclePosition: 1 }), { pid: process.pid, startId: 'x' });

        const queued = await cancel({ id: 'cron-g-20261216T100000Z-0' });
        expect(queued.success).toBe(true);
        expect((await due.list('done'))[0]!.item.result).toMatchObject({ status: 'cancelled' });

        const running = await cancel({ id: 'cron-g-20261216T100000Z-1' });
        expect(running.success).toBe(false);
        if (running.success) throw new Error('unreachable');
        expect(running.data.messages[0]).toContain('is being planned');
        expect(await due.list('running')).toHaveLength(1);
    });

    it('--lumpName cancels every queued due item and every queued and running LumpExecution of the lump, and nothing of another lump', async () => {
        const due = openDueQueue(worker());
        const queue = openExecutionQueue(worker());
        await due.enqueue(fixtureDueItem('cron-g-20261216T100000Z-0', { dueAt: '2026-12-16T10:00:00.000Z' }));
        await due.enqueue(fixtureDueItem('cron-g-20261216T100000Z-1', { dueAt: '2026-12-16T10:00:00.000Z', lumpName: 'beta' }));
        await due.enqueueClaimed(fixtureDueItem('cron-g-20261216T100000Z-2', { dueAt: '2026-12-16T10:00:00.000Z' }), { pid: process.pid, startId: 'x' });
        await queue.enqueue(fixtureLumpExecution('le-queuedalpha001', { worker: true }));
        await queue.enqueue(fixtureLumpExecution('le-queuedbeta0001', { worker: true, lumpName: 'beta' }));
        const executor = await runningExecutor('le-runningalpha01');
        const exited = exitSignal(executor);

        const result = await cancel({}, { lumpName: 'alpha' });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.cancelled.map((outcome) => [outcome.id, outcome.outcome]).sort()).toEqual([
            ['cron-g-20261216T100000Z-0', 'cancelled'],
            ['le-queuedalpha001', 'cancelled'],
            ['le-runningalpha01', 'signalled'],
        ]);
        expect(await exited).toBe('SIGTERM');
        expect((await due.list('queued')).map((entry) => entry.item.id)).toEqual(['cron-g-20261216T100000Z-1']);
        expect(await due.list('running')).toHaveLength(1);
        expect((await queue.list('queued')).map((entry) => entry.item.id)).toEqual(['le-queuedbeta0001']);
    });

    it('needs an id or --lumpName, not both', async () => {
        expect((await cancel({})).success).toBe(false);
        expect((await cancel({ id: 'le-x' }, { lumpName: 'alpha' })).success).toBe(false);
    });
});
