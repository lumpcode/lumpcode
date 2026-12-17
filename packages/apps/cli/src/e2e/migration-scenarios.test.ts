import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { MIGRATE_DAEMONS_TO_GROUPS_URL } from '../utils/legacyDaemonConfigWarning';
import { WORKSPACE_STRATEGY_REMOVED_WARNING } from '../utils/readProjectLocalConfig';
import { NO_GROUP_MESSAGE } from '../utils/readWorkerStatus';
import {
    E2E_GROUP_CRON,
    expectCliOk,
    expectMarkerOnRemote,
    git,
    readExecutionQueue,
    readWorkerStatusJson,
    runE2eCli,
    startWorker,
    useE2eProjects,
    waitForRemoteMarker,
    waitForWorkerStatus,
} from './harness';

const TEST_TIMEOUT_MS = 300_000;

const DAEMON_FILE = '.lumpcode/daemons/main.json';

const countLink = (text: string) => text.split(MIGRATE_DAEMONS_TO_GROUPS_URL).length - 1;

/** Decision 17: daemons become groups, as an operator upgrading a 0.11 repo meets it. */
describe('E2E migration from daemons to groups', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('MIGRATION-M1 daemon files and no group on origin/main: start, worker-status and worker-log warn once with the link; the worker schedules nothing and says only lumpcode run starts work', async () => {
        const project = await createProject({
            lumps: [{ name: 'alpha' }],
            extraFiles: { [DAEMON_FILE]: JSON.stringify({ discoveryBranch: 'main', include: ['alpha'], cronSetup: '* * * * * *' }) },
        });

        const started = await runE2eCli({ project, args: ['start'] });
        expectCliOk(started, 'start');
        expect(countLink(started.stdout + started.stderr)).toBe(1);
        expect(started.stdout).toContain('.lumpcode/daemons/');

        // A daemon file that fires every second: had it been read, a LumpExecution would exist soon.
        const running = await waitForWorkerStatus({ project, what: 'the orchestrator read main', predicate: (s) => s.processes.orchestrator.up && s.watchedBranches.length > 0 });
        expect(running.groups).toEqual([]);
        expect(running.notes).toContain(NO_GROUP_MESSAGE);

        const status = await runE2eCli({ project, args: ['worker-status'] });
        expectCliOk(status, 'worker-status');
        expect(countLink(status.stdout + status.stderr)).toBe(1);
        expect(status.stdout).toContain(NO_GROUP_MESSAGE);

        const statusJson = await runE2eCli({ project, args: ['worker-status', '--json'] });
        expect(statusJson.code).toBe(0);
        expect(() => JSON.parse(statusJson.stdout)).not.toThrow();
        expect(countLink(statusJson.stderr)).toBe(1);

        const log = await runE2eCli({ project, args: ['worker-log', '--noFollow', '--lines', '0'] });
        expect(log.code).toBe(0);
        expect(countLink(log.stdout + log.stderr)).toBe(1);

        await new Promise((resolve) => setTimeout(resolve, 5_000));
        const after = await readWorkerStatusJson(project);
        expect(after.dueQueue.queued.length + after.dueQueue.running.length).toBe(0);
        expect(readExecutionQueue(project, 'queued').length + readExecutionQueue(project, 'running').length + readExecutionQueue(project, 'done').length).toBe(0);
    }, TEST_TIMEOUT_MS);

    it('MIGRATION-M2 removed commands and options fail naming their replacement', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }] });

        const daemonStatus = await runE2eCli({ project, args: ['daemon-status', '--json'] });
        expect(daemonStatus.code).toBe(1);
        expect(daemonStatus.stderr).toContain('`lumpcode daemon-status` was removed in 0.12.0');
        expect(daemonStatus.stderr).toContain('`lumpcode worker-status`');
        expect(daemonStatus.json.messages).toEqual(['`lumpcode daemon-status` was removed in 0.12.0: use `lumpcode worker-status`.']);

        const daemonLog = await runE2eCli({ project, args: ['daemon-log', '--json'] });
        expect(daemonLog.code).toBe(1);
        expect(daemonLog.stderr).toContain('`lumpcode worker-log`');

        const startDaemonId = await runE2eCli({ project, args: ['start', '--daemonId', 'main', '--json'] });
        expect(startDaemonId.code).toBe(1);
        expect(startDaemonId.stderr).toContain('`lumpcode start --daemonId` was removed in 0.12.0');
        expect(startDaemonId.stderr).toContain('commit a group');

        const foreground = await runE2eCli({ project, args: ['start', '--foreground', '--json'] });
        expect(foreground.code).toBe(1);
        expect(foreground.stderr).toContain('`lumpcode start`, then `lumpcode worker-log`');

        // Nothing was launched by the refused starts.
        expect((await readWorkerStatusJson(project)).state).toBe('stopped');
    }, TEST_TIMEOUT_MS);

    it('MIGRATION-M3 project-setup scaffolds the global group and /discovery/; once committed and pushed, start fires it and a marker lands', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }] });
        const lumpcodeDir = path.join(project.projectRoot, '.lumpcode');
        // Keep the e2e lump and its agent module, then scaffold the rest as a new project would.
        const kept = path.join(project.homeDir, 'kept-lumpcode');
        await fs.rename(lumpcodeDir, kept);
        git('rm -r -q --cached .lumpcode', project.projectRoot);

        const setup = await runE2eCli({ project, args: ['project-setup', '--projectName', project.projectName, '--mode', 'dedicated', '--json'] });
        expectCliOk(setup, 'project-setup');
        expect(setup.json.messages.join('\n')).toContain('.lumpcode/groups/global.json');
        expect(setup.json.messages.join('\n')).toMatch(/commit and push/);
        expect((await fs.readFile(path.join(lumpcodeDir, '.gitignore'), 'utf-8')).split('\n')).toContain('/discovery/');
        const globalGroupPath = path.join(lumpcodeDir, 'groups', 'global.json');
        const scaffolded = JSON.parse(await fs.readFile(globalGroupPath, 'utf-8')) as Record<string, unknown>;
        expect(scaffolded).toMatchObject({ discoveryBranch: 'main', cron: '*/5 * * * *' });

        await fs.cp(path.join(kept, 'lumps'), path.join(lumpcodeDir, 'lumps'), { recursive: true });
        await fs.cp(path.join(kept, 'commands'), path.join(lumpcodeDir, 'commands'), { recursive: true });
        // The only change to the scaffold: fire every second instead of every 5 minutes, so the test does not wait.
        await fs.writeFile(globalGroupPath, `${JSON.stringify({ ...scaffolded, cron: E2E_GROUP_CRON }, null, 2)}\n`);
        git('add -A', project.projectRoot);
        git('commit -q -m "lumpcode project-setup"', project.projectRoot);
        git('push -q origin main', project.projectRoot);
        expect(git('ls-files .lumpcode/local.json', project.projectRoot)).toBe('');

        await startWorker(project);
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'alpha', contextName: 'README', timeoutMs: 150_000 });
        const status = await readWorkerStatusJson(project);
        expect(status.groups.map((group) => group.id)).toEqual(['global']);
        const done = readExecutionQueue(project, 'done');
        expect(done.some((item) => item.lumpName === 'alpha' && item.result?.status === 'pushed')).toBe(true);
    }, TEST_TIMEOUT_MS);

    it('MIGRATION-M4 a local.json workspaceStrategy prints the removal warning and the run still pushes', async () => {
        const project = await createProject({
            localJson: { workspaceStrategy: 'checkout' } as never,
            lumps: [{ name: 'alpha' }],
        });
        const ran = await runE2eCli({ project, args: ['run', 'alpha', '--json'] });
        expectCliOk(ran, 'run');
        expect(`${ran.stdout}\n${ran.stderr}`).toContain(WORKSPACE_STRATEGY_REMOVED_WARNING);
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'alpha', contextName: 'README' });
    }, TEST_TIMEOUT_MS);
});
