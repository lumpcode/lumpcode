import { describe, expect, it } from 'vitest';

import { pollUntil } from '../utils';
import {
    E2E_GROUP_CRON,
    expectCliOk,
    expectRunFailedTooManyOpenBranches,
    gateDirOf,
    gatedRuns,
    gatedWorkflowSource,
    listRemoteLumpBranches,
    openGate,
    readExecutionQueue,
    readWorkerLog,
    runE2eCli,
    startWorker,
    useE2eProjects,
    waitForRemoteMarker,
    waitForWorkerStatus,
} from './harness';

const TEST_TIMEOUT_MS = 360_000;

describe('E2E worker concurrency', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('WORKER-C1 a lumpcode run while the worker runs the same lump: no context runs twice; capacity counts only the worker\'s LumpExecutions', async () => {
        const lumpName = 'gated';
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', maxParallelRun: 1 },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            extraFiles: { 'SECOND.md': '# second\n' },
            lumps: [{ name: lumpName, workflowSource: gatedWorkflowSource({ lumpName }) }],
        });
        const gateDir = gateDirOf(project);
        await startWorker(project);
        const workerRun = (await pollUntil({
            timeoutMs: 150_000,
            intervalMs: 300,
            timeoutError: 'the worker never started its LumpExecution',
            poll: () => readExecutionQueue(project, 'running').find((item) => item.dueItemId !== undefined),
        }))!;

        // The run plans while the worker holds its context: it takes the other one.
        const run = runE2eCli({ project, args: ['run', lumpName, '--json'], timeoutMs: 300_000 });
        const manual = (await pollUntil({
            timeoutMs: 120_000,
            intervalMs: 300,
            timeoutError: 'the run never started its LumpExecution',
            poll: () => readExecutionQueue(project, 'running').find((item) => item.dueItemId === undefined),
        }))!;
        expect(manual.contextNames).not.toEqual(workerRun.contextNames);

        const status = await waitForWorkerStatus({
            project,
            what: 'one worker LumpExecution and one run apart',
            predicate: (s) => s.capacity.running === 1 && s.capacity.runLumpExecutions === 1,
        });
        expect(status.capacity).toMatchObject({ running: 1, maxParallelRun: 1, runLumpExecutions: 1 });
        expect(status.executionQueue.running.find((item) => item.id === manual.id)).toMatchObject({ origin: 'run' });

        openGate(gateDir, lumpName);
        expectCliOk(await run, 'run');
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'README', timeoutMs: 120_000 });
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'SECOND', timeoutMs: 120_000 });
        expect(gatedRuns(gateDir).sort()).toEqual([`${lumpName} README`, `${lumpName} SECOND`]);
    }, TEST_TIMEOUT_MS);

    it('WORKER-C2 maximumNumberOfConcurrentBranches reached: the worker plans nothing more for the lump and run fails naming the cap', async () => {
        const lumpName = 'capped';
        const project = await createProject({
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            extraFiles: { 'SECOND.md': '# second\n' },
            lumps: [{ name: lumpName, maximumNumberOfConcurrentBranches: 1 }],
        });
        await startWorker(project);
        const first = (await pollUntil({
            timeoutMs: 150_000,
            intervalMs: 300,
            timeoutError: () => new Error(`no LumpExecution pushed\n${readWorkerLog(project).slice(-4000)}`),
            poll: () => readExecutionQueue(project, 'done').find((item) => item.result?.status === 'pushed'),
        }))!;
        const openBranch = `lump/${lumpName}/${first.contextNames[0]}`;

        // Three more ticks: the cap holds, nothing else is planned for the lump.
        await new Promise((resolve) => setTimeout(resolve, 95_000));
        expect(listRemoteLumpBranches(project.remoteDir, lumpName)).toEqual([openBranch]);
        expect(readExecutionQueue(project, 'done').filter((item) => item.lumpName === lumpName && item.result?.status === 'pushed')).toHaveLength(1);
        expect([...readExecutionQueue(project, 'queued'), ...readExecutionQueue(project, 'running')]).toEqual([]);

        const run = await runE2eCli({ project, args: ['run', lumpName, '--json'] });
        expectRunFailedTooManyOpenBranches(run, { maximumNumberOfConcurrentBranches: 1, openBranches: [openBranch] });
    }, TEST_TIMEOUT_MS);
});
