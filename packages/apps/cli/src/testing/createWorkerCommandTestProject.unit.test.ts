import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createWorkerCommandTestProject } from './createWorkerCommandTestProject';
import { removeTempTestDirs } from '../utils';

describe('createWorkerCommandTestProject', () => {
    let projectRoot: string | undefined;
    let globalConfigFolderPath: string | undefined;

    afterEach(async () => {
        if (projectRoot !== undefined && globalConfigFolderPath !== undefined) {
            await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
            projectRoot = undefined;
            globalConfigFolderPath = undefined;
        }
    });

    it('scaffolds a dedicated project with alpha lump, project.json, local.json, and README', async () => {
        const result = await createWorkerCommandTestProject({
            prefix: 'lump-worker-cmd-fixture-',
            projectName: 'fixture-project',
        });
        projectRoot = result.projectRoot;
        globalConfigFolderPath = result.globalConfigFolderPath;

        expect(result).toEqual({
            projectRoot: expect.any(String),
            globalConfigFolderPath: expect.any(String),
            localConfigFolderPath: path.join(result.projectRoot, '.lumpcode'),
            projectName: 'fixture-project',
        });

        await expect(fs.access(path.join(result.projectRoot, '.git'))).resolves.toBeUndefined();
        await expect(
            fs.access(path.join(result.localConfigFolderPath, 'lumps', 'alpha', 'config.ts')),
        ).resolves.toBeUndefined();

        const projectJson = JSON.parse(
            await fs.readFile(path.join(result.localConfigFolderPath, 'project.json'), 'utf-8'),
        );
        expect(projectJson).toEqual({ projectName: 'fixture-project' });

        const localJson = JSON.parse(
            await fs.readFile(path.join(result.localConfigFolderPath, 'local.json'), 'utf-8'),
        );
        expect(localJson).toEqual({ mode: 'dedicated', primaryBranch: 'main' });

        expect(await fs.readFile(path.join(result.projectRoot, 'README.md'), 'utf-8')).toBe('# test\n');
    });

    it('honors lumpName', async () => {
        const result = await createWorkerCommandTestProject({
            prefix: 'lump-worker-cmd-fixture-',
            projectName: 'beta-project',
            lumpName: 'beta',
        });
        projectRoot = result.projectRoot;
        globalConfigFolderPath = result.globalConfigFolderPath;

        await expect(
            fs.access(path.join(result.localConfigFolderPath, 'lumps', 'beta', 'config.ts')),
        ).resolves.toBeUndefined();
        await expect(
            fs.access(path.join(result.localConfigFolderPath, 'lumps', 'alpha', 'config.ts')),
        ).rejects.toMatchObject({ code: 'ENOENT' });
    });
});
