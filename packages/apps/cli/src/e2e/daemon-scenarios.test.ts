import { describe, expect, it, vi } from 'vitest';

import { existsSync, readFileSync } from 'node:fs';

import { workerLogFilePath } from '../utils';
import {
    daemonPathsForProject,
    expectCliOk,
    pushE2eGroup,
    runE2eCli,
    waitForRemoteMarker,
    expectMarkerOnRemote,
    lumpBranchName,
    remoteHasBranch,
    runWorkerUntilMarkers,
    useE2eProjects,
    waitForWorkerGone,
} from './harness';

describe('E2E daemon scenarios', () => {
    const { createProject } = useE2eProjects({ stopDaemonOnTeardown: true });

    it('DAEMON-S1 the detached worker runs a group', async () => {
        const lumpName = 'daemonLump';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        await runWorkerUntilMarkers({
            project,
            lumpName,
            waitFor: [{ lumpName, contextName: 'README' }],
        });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: 'README' });
    });

    it('DAEMON-S3 multi-lump-global-daemon', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }, { name: 'beta' }] });
        await runWorkerUntilMarkers({
            project,
            waitFor: [
                { lumpName: 'alpha', contextName: 'README' },
                { lumpName: 'beta', contextName: 'README' },
            ],
        });
    });

    it('DAEMON-S4 lump-disabled-skipped', async () => {
        const project = await createProject({
                lumps: [
                    { name: 'enabled' },
                    { name: 'disabled', disabled: true },
                ],
            });
        await runWorkerUntilMarkers({
            project,
            waitFor: [{ lumpName: 'enabled', contextName: 'README' }],
        });
        expect(
            remoteHasBranch({
                remoteDir: project.remoteDir,
                branch: lumpBranchName('disabled', 'README'),
            }),
        ).toBe(false);
    });

    it('DAEMON-S5 per-lump-daemon', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }, { name: 'beta' }] });
        const { metaFilePath } = daemonPathsForProject(project, 'alpha');
        expect(metaFilePath).toContain(`${project.projectName}.alpha.daemon.meta.json`);

        await runWorkerUntilMarkers({
            project,
            lumpName: 'alpha',
            waitFor: [{ lumpName: 'alpha', contextName: 'README' }],
        });
        expect(
            remoteHasBranch({
                remoteDir: project.remoteDir,
                branch: lumpBranchName('beta', 'README'),
            }),
        ).toBe(false);
    });

    it('DAEMON-S6 detached start runs the groups, stop ends the worker', async () => {
        const lumpName = 'detached';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        pushE2eGroup({ project });

        const started = await runE2eCli({ project, args: ['start', '--json'] });
        expectCliOk(started, 'start');
        const pid = started.json.data?.pid as number;
        expect(started.json.data).toMatchObject({ status: 'started', pid: expect.any(Number) });

        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'README', timeoutMs: 120_000 });
        const logPath = workerLogFilePath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: project.projectName });
        expect(existsSync(logPath)).toBe(true);
        expect(readFileSync(logPath, 'utf8')).toContain('tick');

        const stopped = await runE2eCli({ project, args: ['stop', '--json'] });
        expectCliOk(stopped, 'stop');
        // The supervisor: stopped at once, or once the last executor ends (drain).
        await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 45_000, interval: 200 });
        await waitForWorkerGone(project);
    });
});

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}
