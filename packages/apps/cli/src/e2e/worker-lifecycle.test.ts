import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { pollUntil } from '../utils';
import {
    createE2eProject,
    E2E_GROUP_CRON,
    expectCliOk,
    gateDirOf,
    git,
    gatedPid,
    gatedRuns,
    gatedWorkflowSource,
    isAlive,
    killWorkerProcess,
    listLocalWorktreesAndLumpBranches,
    lumpBranchName,
    openGate,
    readExecutionQueue,
    readWorkerStatusJson,
    remoteHasBranch,
    runCli,
    runE2eCli,
    startWorker,
    useE2eProjects,
    waitForRemoteMarker,
    waitForWorkerGone,
    waitForWorkerStatus,
    workerPathsForProject,
    type E2eProject,
} from './harness';

const TEST_TIMEOUT_MS = 360_000;

/** A project whose lump `gated` waits on its gate (`gateDirOf`), with a committed every-second group. */
async function gatedProject(createProject: (input: Parameters<typeof createE2eProject>[0]) => Promise<E2eProject>, input: { contexts?: string[]; maxParallelRun?: number } = {}) {
    const contexts = input.contexts ?? ['README'];
    const project = await createProject({
        localJson: { mode: 'dedicated', primaryBranch: 'main', maxParallelRun: input.maxParallelRun ?? 1 },
        groups: { e2e: { cron: E2E_GROUP_CRON } },
        extraFiles: Object.fromEntries(contexts.filter((name) => name !== 'README').map((name) => [`${name}.md`, `# ${name}\n`])),
        lumps: [{ name: 'gated', workflowSource: gatedWorkflowSource({ lumpName: 'gated' }) }],
    });
    return { project, gateDir: gateDirOf(project) };
}

/** Polls until the gated context's shell call started (its pid file) and returns the running LumpExecution. */
async function waitForGatedRunning(project: E2eProject, gateDir: string, contextName = 'README') {
    return (await pollUntil({
        timeoutMs: 150_000,
        intervalMs: 300,
        timeoutError: `gated ${contextName} never started`,
        poll: () => {
            if (gatedPid(gateDir, 'gated', contextName) === undefined) return undefined;
            return readExecutionQueue(project, 'running').find((item) => item.contextNames.includes(contextName) && item.leftovers?.calls?.length);
        },
    }))!;
}

async function waitForDone(project: E2eProject, id: string) {
    return (await pollUntil({
        timeoutMs: 90_000,
        intervalMs: 300,
        timeoutError: `${id} never reached done/`,
        poll: () => readExecutionQueue(project, 'done').find((item) => item.id === id && item.result),
    }))!;
}

describe('E2E worker lifecycle', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('WORKER-L1 a committed group fires and pushes; start twice is a no-op; worker-status and worker-log --process / --execution; stop', async () => {
        const project = await createProject({ groups: { e2e: { cron: E2E_GROUP_CRON } }, lumps: [{ name: 'alpha' }] });

        const first = await startWorker(project);
        expect(first.status).toBe('started');
        const second = await runE2eCli({ project, args: ['start'] });
        expectCliOk(second, 'second start');
        expect(second.stdout).toContain(`is already running (pid ${first.pid})`);

        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'alpha', contextName: 'README', timeoutMs: 150_000 });
        const status = await waitForWorkerStatus({ project, what: 'both processes up', predicate: (s) => s.processes.orchestrator.up });
        expect(status).toMatchObject({ state: 'running', processes: { supervisor: { up: true, pid: first.pid } }, groups: [{ id: 'e2e', state: 'ok' }] });
        expect(status.watchedBranches.map((branch) => branch.branch)).toEqual(['main']);

        const done = await pollUntil({ timeoutMs: 30_000, intervalMs: 200, poll: () => readExecutionQueue(project, 'done').find((item) => item.result?.status === 'pushed') });
        const supervisorLog = await runE2eCli({ project, args: ['worker-log', '--noFollow', '--lines', '0', '--process', 'supervisor', '--json'] });
        const supervisorLines = (supervisorLog.json.data as { lines: string[] }).lines;
        expect(supervisorLines.length).toBeGreaterThan(0);
        expect(supervisorLines.every((line) => line.includes('[supervisor]'))).toBe(true);
        const orchestratorLog = await runE2eCli({ project, args: ['worker-log', '--noFollow', '--lines', '0', '--process', 'orchestrator', '--json'] });
        const orchestratorLines = (orchestratorLog.json.data as { lines: string[] }).lines;
        expect(orchestratorLines.some((line) => line.includes('[orchestrator:tick]'))).toBe(true);
        expect(orchestratorLines.every((line) => /\[orchestrator(:[a-z]+)?\]/.test(line))).toBe(true);
        const executionLog = await runE2eCli({ project, args: ['worker-log', '--noFollow', '--lines', '0', '--execution', done!.id, '--json'] });
        const executionLines = (executionLog.json.data as { lines: string[] }).lines;
        expect(executionLines.some((line) => line.includes(`[executor ${done!.id}]`))).toBe(true);
        expect(executionLines.every((line) => line.includes(done!.id))).toBe(true);

        const stopped = await runE2eCli({ project, args: ['stop', '--json'] });
        expectCliOk(stopped, 'stop');
        await waitForWorkerGone(project);
        expect((await readWorkerStatusJson(project)).state).toBe('stopped');
    }, TEST_TIMEOUT_MS);

    it('WORKER-L2 kill -9 of the supervisor (nothing relaunches it, worker-status says so, start brings it back), then of the orchestrator (the supervisor restarts it): no context runs twice, no due item lost, no leftover', async () => {
        const { project, gateDir } = await gatedProject(createProject, { contexts: ['README', 'SECOND'], maxParallelRun: 2 });
        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);

        await killWorkerProcess(project, 'supervisor');
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const orphaned = await readWorkerStatusJson(project);
        expect(orphaned.state).toBe('shouldRunButDoesNot');
        expect(orphaned.notes[0]).toBe('the worker should run but does not: run `lumpcode start`');
        const human = await runE2eCli({ project, args: ['worker-status'] });
        expect(human.stdout.split('\n')[0]).toBe('the worker should run but does not: run `lumpcode start`');
        const lumpStatus = await runE2eCli({ project, args: ['lump-status'] });
        expect(lumpStatus.stderr).toContain('the worker should run but does not');

        const restarted = await startWorker(project);
        expect(restarted.status).toBe('started');
        const before = await waitForWorkerStatus({ project, what: 'orchestrator up', predicate: (s) => s.state === 'running' && s.processes.orchestrator.up });
        const killedOrchestrator = await killWorkerProcess(project, 'orchestrator');
        await waitForWorkerStatus({
            project,
            what: 'the supervisor relaunched the orchestrator',
            timeoutMs: 60_000,
            predicate: (s) => s.processes.orchestrator.up && s.processes.orchestrator.pid !== killedOrchestrator,
        });
        expect(before.processes.supervisor.pid).toBe(restarted.pid);

        openGate(gateDir, 'gated');
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: 'README', timeoutMs: 150_000 });
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: 'SECOND', timeoutMs: 150_000 });
        expect((await waitForDone(project, running.id)).result?.status).toBe('pushed');

        // Each context started once: the executor outlived both kills.
        expect(gatedRuns(gateDir).sort()).toEqual(['gated README', 'gated SECOND']);
        const status = await waitForWorkerStatus({
            project,
            what: 'nothing left running',
            predicate: (s) => s.executionQueue.running.length === 0 && s.dueQueue.running.every((item) => item.ownerAlive !== false),
        });
        expect(status.executionQueue.running).toEqual([]);
        const dueDone = await fs.readdir(path.join(workerPathsForProject(project).dueQueueDir, 'done'));
        expect(dueDone.length).toBeGreaterThan(0);
        await pollUntil({
            timeoutMs: 60_000,
            intervalMs: 500,
            timeoutError: 'execution worktrees left behind',
            poll: () => (listLocalWorktreesAndLumpBranches(project.projectRoot).worktrees.filter((tree) => tree.includes('.lumpcode/worktrees')).length === 0 ? true : undefined),
        });
    }, TEST_TIMEOUT_MS);

    it('WORKER-L3 an executor killed mid-run: its agent processes die, its worktree is removed, its context runs in a later round', async () => {
        const { project, gateDir } = await gatedProject(createProject);
        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);
        const agentPid = gatedPid(gateDir, 'gated', 'README')!;
        const worktreePath = running.leftovers!.worktreePath;

        await killWorkerProcess(project, { executorOf: running.id });

        await pollUntil({ timeoutMs: 90_000, intervalMs: 300, timeoutError: `agent pid ${agentPid} survived its executor`, poll: () => (isAlive(agentPid) ? undefined : true) });
        await pollUntil({ timeoutMs: 90_000, intervalMs: 300, timeoutError: `${worktreePath} was not removed`, poll: async () => ((await fs.access(worktreePath).then(() => true, () => false)) ? undefined : true) });
        expect((await waitForDone(project, running.id)).result?.status).toBe('orphaned');

        openGate(gateDir, 'gated');
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: 'README', timeoutMs: 150_000 });
        expect(gatedRuns(gateDir)).toEqual(['gated README', 'gated README']);
    }, TEST_TIMEOUT_MS);

    it('WORKER-L4 stop drains (the running LumpExecution pushes), then start resumes the queue', async () => {
        const { project, gateDir } = await gatedProject(createProject, { contexts: ['README', 'SECOND'] });
        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);
        const first = running.contextNames[0]!;
        const other = first === 'README' ? 'SECOND' : 'README';

        const stop = await runE2eCli({ project, args: ['stop', '--json'] });
        expectCliOk(stop, 'stop');
        expect(stop.json.data).toMatchObject({ status: 'draining', executors: 1 });
        expect((await readWorkerStatusJson(project)).state).toBe('draining');

        openGate(gateDir, 'gated');
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: first, timeoutMs: 120_000 });
        expect((await waitForDone(project, running.id)).result?.status).toBe('pushed');
        await waitForWorkerGone(project, 90_000);
        expect((await readWorkerStatusJson(project)).state).toBe('stopped');
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName('gated', other) })).toBe(false);

        await startWorker(project);
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: other, timeoutMs: 150_000 });
    }, TEST_TIMEOUT_MS);

    it('WORKER-L5 stop --force cancels the running LumpExecution: its agent stops, nothing is pushed, the context stays toDo', async () => {
        const { project, gateDir } = await gatedProject(createProject);
        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);
        const agentPid = gatedPid(gateDir, 'gated', 'README')!;

        const stop = await runE2eCli({ project, args: ['stop', '--force', '--json'] });
        expectCliOk(stop, 'stop --force');

        expect((await waitForDone(project, running.id)).result?.status).toBe('cancelled');
        await waitForWorkerGone(project);
        await pollUntil({ timeoutMs: 30_000, intervalMs: 200, timeoutError: 'agent survived stop --force', poll: () => (isAlive(agentPid) ? undefined : true) });
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName('gated', 'README') })).toBe(false);
        const contextStatus = await runE2eCli({ project, args: ['context-status', 'gated', 'README', '--json'] });
        expect(JSON.stringify(contextStatus.json.data)).toContain('toDo');
    }, TEST_TIMEOUT_MS);

    it('WORKER-L6 restart while an executor runs, after a newer CLI is installed: the executor finishes, the new processes report the new version', async () => {
        const { project, gateDir } = await gatedProject(createProject);
        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);
        const oldStatus = await waitForWorkerStatus({ project, what: 'orchestrator up', predicate: (s) => s.processes.orchestrator.up });

        // `npm i -g` of a newer version: a copy of the CLI install whose bundle reports another version.
        const cliRoot = path.resolve(__dirname, '..', '..');
        const newInstall = path.join(project.homeDir, 'new-install');
        for (const dir of ['bin', 'dist']) await fs.cp(path.join(cliRoot, dir), path.join(newInstall, dir), { recursive: true });
        await fs.copyFile(path.join(cliRoot, 'package.json'), path.join(newInstall, 'package.json'));
        const oldVersion = oldStatus.processes.supervisor.cliVersion!;
        const newVersion = `${oldVersion}-e2e.1`;
        const bundle = path.join(newInstall, 'dist', 'index.js');
        await fs.writeFile(bundle, (await fs.readFile(bundle, 'utf8')).replace(`"${oldVersion}"`, `"${newVersion}"`));

        const restart = await runCli({
            executable: process.execPath,
            projectRoot: project.projectRoot,
            homeDir: project.homeDir,
            args: [path.join(newInstall, 'bin', 'lumpcode.js'), 'restart', '--json'],
        });
        expect(restart.code, restart.stderr || restart.stdout).toBe(0);

        const status = await waitForWorkerStatus({
            project,
            what: 'the new processes took over',
            predicate: (s) => s.processes.supervisor.cliVersion === newVersion && s.processes.orchestrator.cliVersion === newVersion,
        });
        expect(status.processes.supervisor.pid).not.toBe(oldStatus.processes.supervisor.pid);
        expect(readExecutionQueue(project, 'running').map((item) => item.id)).toContain(running.id);

        openGate(gateDir, 'gated');
        expect((await waitForDone(project, running.id)).result?.status).toBe('pushed');
        expect(gatedRuns(gateDir)).toEqual(['gated README']);
    }, TEST_TIMEOUT_MS);

    it('WORKER-L7 cancel of a queued and of a running LumpExecution', async () => {
        const { project, gateDir } = await gatedProject(createProject, { contexts: ['README', 'SECOND'] });

        // Queued: written while the worker is stopped, cancelled before it starts; its context is free again.
        const { executionQueueDir } = workerPathsForProject(project);
        await fs.mkdir(path.join(executionQueueDir, 'queued'), { recursive: true });
        const queuedId = 'le-e2equeued00000001';
        const sha = git('rev-parse main', project.remoteDir);
        await fs.writeFile(
            path.join(executionQueueDir, 'queued', `${queuedId}.json`),
            JSON.stringify({ version: 1, id: queuedId, createdAt: new Date().toISOString(), dueItemId: 'cron-e2e-manual-0', groupId: 'e2e', trigger: 'cron', lumpName: 'gated', discoveryBranch: 'main', plannedSha: sha, baseBranch: 'main', contextNames: ['SECOND'], branchSuffix: 'SECOND' }),
        );
        const cancelQueued = await runE2eCli({ project, args: ['cancel', 'le-e2equeued', '--json'] });
        expectCliOk(cancelQueued, 'cancel queued');
        expect(cancelQueued.json.messages.join(' ')).toContain('context-status --setToFinished');
        expect(readExecutionQueue(project, 'done').find((item) => item.id === queuedId)?.result?.status).toBe('cancelled');

        await startWorker(project);
        const running = await waitForGatedRunning(project, gateDir);
        const agentPid = gatedPid(gateDir, 'gated', running.contextNames[0]!)!;
        const cancelRunning = await runE2eCli({ project, args: ['cancel', running.id, '--json'] });
        expectCliOk(cancelRunning, 'cancel running');
        expect((await waitForDone(project, running.id)).result?.status).toBe('cancelled');
        await pollUntil({ timeoutMs: 30_000, intervalMs: 200, timeoutError: 'agent survived cancel', poll: () => (isAlive(agentPid) ? undefined : true) });
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName('gated', running.contextNames[0]!) })).toBe(false);

        // Cancelling does not remove the work: both contexts run later.
        openGate(gateDir, 'gated');
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: 'README', timeoutMs: 150_000 });
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'gated', contextName: 'SECOND', timeoutMs: 150_000 });
    }, TEST_TIMEOUT_MS);
});
