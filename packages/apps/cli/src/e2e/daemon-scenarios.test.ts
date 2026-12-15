import { describe, expect, it } from 'vitest';

import {
    daemonPathsForProject,
    expectMarkerOnRemote,
    lumpBranchName,
    remoteHasBranch,
    runForegroundUntilMarkers,
    useE2eProjects,
} from './harness';

describe('E2E daemon scenarios', () => {
    const { createProject } = useE2eProjects({ stopDaemonOnTeardown: true });

    it('DAEMON-S1 daemon-foreground-tick', async () => {
        const lumpName = 'daemonLump';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        await runForegroundUntilMarkers({
            project,
            lumpName,
            waitFor: [{ lumpName, contextName: 'README' }],
        });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: 'README' });
    });

    it('DAEMON-S3 multi-lump-global-daemon', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }, { name: 'beta' }] });
        await runForegroundUntilMarkers({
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
        await runForegroundUntilMarkers({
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

        await runForegroundUntilMarkers({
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
});
