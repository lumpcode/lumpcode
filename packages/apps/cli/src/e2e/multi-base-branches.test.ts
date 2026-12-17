import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
    defaultE2eLumpConfigTs,
    expectCliOk,
    expectMarkerOnRemote,
    git,
    lumpBranchName,
    pushIntegrationBranch,
    remoteHasBranch,
    runE2eCli,
    readExecutionQueue,
    runWorkerUntilMarkers,
    sharedModeCopyPath,
    useE2eProjects,
    writeE2eLumpFixture,
} from './harness';

const releaseLineConfig = {
    discoveryBranch: 'ver/0.0.9',
    baseBranch: 'ver/0.0.9',
} as const;

/** One lump on main and ver/0.0.9: one context per line, its priority set per branch; the workflow writes the e2e marker. */
function rankLumpConfigTs(input: { lumpName: string; mainPriority: number }): string {
    const marker = JSON.stringify(`.lumpcode/e2e-markers/${input.lumpName}/`);
    return `export default {
  discoveryBranches: ['ver/0.0.9', 'main'],
  baseBranch: 'main',
  numberOfContextsPerBranch: 1,
  getContextListFn: ({ discoveryBranch }) => [{
    name: 'ctx-' + discoveryBranch.replace(/\\W/g, '-'),
    variables: {},
    options: { priority: discoveryBranch === 'main' ? ${input.mainPriority} : 5 },
  }],
  async workflow({ context, shell }) {
    await shell({
      executable: process.env.LUMPCODE_E2E_NODE || 'node',
      args: ['-e', 'const fs=require("node:fs"); const path=require("node:path"); const file=process.env.MARKER; fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,"");'],
    }, { env: { MARKER: ${marker} + context.name + '.done' } });
    return { message: 'ranked' };
  },
};
`;
}

describe('E2E multi discovery branches', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('WORKER-MDB-S1 one worker round with a group runs lumps on main and ver/0.0.9', async () => {
        const project = await createProject({
            localJson: {
                mode: 'dedicated',
                primaryBranch: 'main',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [{ name: 'mainLine', discoveryBranch: 'main' }],
        });
        await pushIntegrationBranch(project, 'ver/0.0.9', async (root) => {
            await writeE2eLumpFixture({
                projectRoot: root,
                lumpName: 'releaseLine',
                configOverrides: releaseLineConfig,
            });
        });

        await runWorkerUntilMarkers({
            project,
            waitFor: [
                { lumpName: 'mainLine', contextName: 'README' },
                { lumpName: 'releaseLine', contextName: 'README' },
            ],
        });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'mainLine', contextName: 'README' });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'releaseLine', contextName: 'README' });
    });

    it.each([
        ['equal priorities: the first discoveryBranches entry (ver/0.0.9) is planned first', 5, 'ver/0.0.9'],
        ['a better priority on main wins over the discoveryBranches order', 1, 'main'],
    ])('WORKER-MDB-S2 lines rank by priority, then by discoveryBranches order (decision 12): %s', async (_title, mainPriority, firstBranch) => {
        const lumpName = 'rankLump';
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranches: ['main', 'ver/0.0.9'], maxParallelRun: 1 },
            lumps: [{ name: lumpName, useE2eAgent: false, configTs: rankLumpConfigTs({ lumpName, mainPriority }) }],
        });
        git('push -q origin main:ver/0.0.9', project.projectRoot);

        await runWorkerUntilMarkers({ project, waitFor: [{ lumpName, contextName: `ctx-${firstBranch.replace(/\W/g, '-')}` }] });

        const done = readExecutionQueue(project, 'done').filter((item) => item.lumpName === lumpName);
        done.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
        expect(done[0]?.discoveryBranch).toBe(firstBranch);
    }, 240_000);

    it('WORKER-MDB-S5 a lump that exists only on ver/0.0.9 runs from the worker', async () => {
        const project = await createProject({
            localJson: {
                mode: 'dedicated',
                primaryBranch: 'main',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [{ name: 'mainLine', discoveryBranch: 'main' }],
        });
        await pushIntegrationBranch(project, 'ver/0.0.9', async (root) => {
            await writeE2eLumpFixture({
                projectRoot: root,
                lumpName: 'releaseLine',
                configOverrides: releaseLineConfig,
            });
        });

        await runWorkerUntilMarkers({
            project,
            waitFor: [
                { lumpName: 'mainLine', contextName: 'README' },
                { lumpName: 'releaseLine', contextName: 'README' },
            ],
        });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'mainLine', contextName: 'README' });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'releaseLine', contextName: 'README' });
    });

    it('WORKER-MDB-S3 the same lump name on two branches: the worker runs it', async () => {
        const project = await createProject({
            localJson: {
                mode: 'dedicated',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [{ name: 'sharedName', discoveryBranch: 'main' }],
        });
        await pushIntegrationBranch(project, 'ver/0.0.9', async (root) => {
            const lumpDir = path.join(root, '.lumpcode', 'lumps', 'sharedName');
            await fs.mkdir(lumpDir, { recursive: true });
            await fs.writeFile(
                path.join(lumpDir, 'config.ts'),
                defaultE2eLumpConfigTs({ command: 'e2e-agent', fields: { discoveryBranch: 'ver/0.0.9' } }),
                'utf-8',
            );
        });

        await runWorkerUntilMarkers({
            project,
            waitFor: [
                { lumpName: 'sharedName', contextName: 'README' },
            ],
        });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'sharedName', contextName: 'README' });
    });

    it('WORKER-MDB-S4 a group including releaseLine runs only that lump', async () => {
        const project = await createProject({
            localJson: {
                mode: 'dedicated',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [{ name: 'mainLine', discoveryBranch: 'main' }],
        });
        // The worker reads lumps committed on origin only: releaseLine lives on ver/0.0.9.
        await pushIntegrationBranch(project, 'ver/0.0.9', async (root) => {
            await writeE2eLumpFixture({
                projectRoot: root,
                lumpName: 'releaseLine',
                configOverrides: releaseLineConfig,
            });
        });

        await runWorkerUntilMarkers({
            project,
            include: 'releaseLine',
            waitFor: [{ lumpName: 'releaseLine', contextName: 'README' }],
        });
        expect(
            remoteHasBranch({
                remoteDir: project.remoteDir,
                branch: lumpBranchName('mainLine', 'README'),
            }),
        ).toBe(false);
    });

    it('RUN-MDB-S1 lumpcode run releaseLine from main checkout succeeds', async () => {
        const project = await createProject({
            localJson: {
                mode: 'dedicated',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [],
        });
        // The lump is committed on its discovery branch only: run reads it there, never from the main worktree's tree.
        await pushIntegrationBranch(project, 'ver/0.0.9', async (root) => {
            await writeE2eLumpFixture({
                projectRoot: root,
                lumpName: 'releaseLine',
                configOverrides: releaseLineConfig,
            });
        });
        expect(git('rev-parse --abbrev-ref HEAD', project.projectRoot)).toBe('main');

        expectCliOk(
            await runE2eCli({ project, args: ['run', 'releaseLine', '--json'] }),
            'run releaseLine',
        );
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'releaseLine', contextName: 'README' });
    });

    it('RUN-MDB-S2 unlisted discoveryBranch fails run --json envelope', async () => {
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main' },
            lumps: [{ name: 'legacyLine', discoveryBranch: 'ver/0.0.7' }],
        });
        const result = await runE2eCli({ project, args: ['run', 'legacyLine', '--json'] });
        expect(result.code).not.toBe(0);
        expect(`${result.stdout}\n${result.stderr}`).toMatch(/discoveryBranch|primaryBranches|ver\/0\.0\.7/i);
    });

    it('CLEAN-MDB-S1 clean removes lump branches without switching checkout', async () => {
        const project = await createProject({
            localJson: {
                mode: 'shared',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
            lumps: [{ name: 'cleanLump' }],
        });
        const lumpName = 'cleanLump';
        const ctx = 'README';
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'seed branch');

        const branchBefore = git('rev-parse --abbrev-ref HEAD', project.projectRoot).trim();
        expectCliOk(await runE2eCli({ project, args: ['clean', '--json'] }), 'clean');
        const branchAfter = git('rev-parse --abbrev-ref HEAD', project.projectRoot).trim();
        expect(branchAfter).toBe(branchBefore);

        expect(
            remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) }),
        ).toBe(false);

        const copyPath = sharedModeCopyPath(project.globalConfigFolderPath, project.projectName);
        expect(
            remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) }),
        ).toBe(false);
        void copyPath;
    });
});
