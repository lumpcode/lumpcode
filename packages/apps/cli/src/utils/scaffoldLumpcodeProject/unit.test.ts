import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { parseGroupConfigFile } from '../groupConfig';
import { LUMPCODE_GITIGNORE_BODY, scaffoldLumpcodeProject } from './main';

describe('scaffoldLumpcodeProject', () => {
    let projectRoot: string;

    beforeEach(async () => {
        const dirs = await createTempTestDirs({
            prefix: 'lump-scaffold-',
            remote: false,
            global: false,
            mkdirLocalConfig: false,
        });
        projectRoot = dirs.projectRoot;
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot });
    });

    it('writes a fresh .lumpcode tree with mode-only local.json and the gitignore lines', async () => {
        const result = await scaffoldLumpcodeProject({
            projectRoot,
            project: { projectName: 'my-app', primaryBranch: 'main' },
            local: { mode: 'shared' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const lumpcodeDir = path.join(projectRoot, '.lumpcode');
        expect(result.data).toEqual({ lumpcodeDir });

        await Promise.all([
            fs.access(path.join(lumpcodeDir, 'lumps')),
            fs.access(path.join(lumpcodeDir, 'commands')),
        ]);

        const projectRaw = await fs.readFile(path.join(lumpcodeDir, 'project.json'), 'utf-8');
        expect(projectRaw).toBe(`${JSON.stringify({ projectName: 'my-app', primaryBranch: 'main' }, null, 2)}\n`);

        const localRaw = await fs.readFile(path.join(lumpcodeDir, 'local.json'), 'utf-8');
        expect(localRaw).toBe(`${JSON.stringify({ mode: 'shared' }, null, 2)}\n`);

        const gitignore = await fs.readFile(path.join(projectRoot, '.lumpcode', '.gitignore'), 'utf-8');
        expect(gitignore).toBe(LUMPCODE_GITIGNORE_BODY);
        await expect(fs.access(path.join(projectRoot, '.gitignore'))).rejects.toThrow();
    });

    it('fails when .lumpcode already exists', async () => {
        const first = await scaffoldLumpcodeProject({
            projectRoot,
            project: { projectName: 'my-app', primaryBranch: 'main' },
            local: { mode: 'shared' },
        });
        expect(first.success).toBe(true);

        const second = await scaffoldLumpcodeProject({
            projectRoot,
            project: { projectName: 'other', primaryBranch: 'develop' },
            local: { mode: 'dedicated' },
        });
        expect(second.success).toBe(false);
        if (second.success) throw new Error('unreachable');
        expect(second.data).toContain(`A Lumpcode project already exists at ${path.join(projectRoot, '.lumpcode')}`);

        const projectRaw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'project.json'), 'utf-8');
        expect(JSON.parse(projectRaw)).toEqual({ projectName: 'my-app', primaryBranch: 'main' });
    });

    it('writes the global group: the primary branch, every 5 minutes, the group schema', async () => {
        const result = await scaffoldLumpcodeProject({
            projectRoot,
            project: { projectName: 'my-app', primaryBranch: 'develop' },
            local: { mode: 'dedicated' },
        });
        expect(result.success).toBe(true);

        const groupRaw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'groups', 'global.json'), 'utf-8');
        expect(groupRaw.endsWith('}\n')).toBe(true);
        expect(JSON.parse(groupRaw)).toEqual({
            $schema: 'https://lumpcode.com/schemas/groupConfig.schema.json',
            discoveryBranch: 'develop',
            cron: '*/5 * * * *',
        });
        const parsed = parseGroupConfigFile({ path: '.lumpcode/groups/global.json', text: groupRaw });
        expect(parsed.success).toBe(true);

        const localRaw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8');
        expect(JSON.parse(localRaw)).toEqual({ mode: 'dedicated' });
    });

    it('the .gitignore body keeps discovery worktree slots and execution worktrees out of git', () => {
        const lines = LUMPCODE_GITIGNORE_BODY.split('\n');
        expect(lines).toContain('/discovery/');
        expect(lines).toContain('/worktrees/');
        expect(lines).toContain('/local.json');
    });

    it('writes maxParallelRun only when the caller passed a value other than 1', async () => {
        const written = await scaffoldLumpcodeProject({
            projectRoot,
            project: { projectName: 'my-app', primaryBranch: 'main' },
            local: { mode: 'dedicated', maxParallelRun: 2 },
        });
        expect(written.success).toBe(true);
        const writtenRaw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8');
        expect(JSON.parse(writtenRaw)).toEqual({ mode: 'dedicated', maxParallelRun: 2 });

        const omittedDirs = await createTempTestDirs({
            prefix: 'lump-scaffold-mpr1-',
            remote: false,
            global: false,
            mkdirLocalConfig: false,
        });
        try {
            const omitted = await scaffoldLumpcodeProject({
                projectRoot: omittedDirs.projectRoot,
                project: { projectName: 'my-app', primaryBranch: 'main' },
                local: { mode: 'shared', maxParallelRun: 1 },
            });
            expect(omitted.success).toBe(true);
            const omittedRaw = await fs.readFile(
                path.join(omittedDirs.projectRoot, '.lumpcode', 'local.json'),
                'utf-8',
            );
            expect(JSON.parse(omittedRaw)).toEqual({ mode: 'shared' });
        } finally {
            await removeTempTestDirs({ projectRoot: omittedDirs.projectRoot });
        }
    });
});

describe('scaffoldLumpcodeProject — authoring types (cli-bundled-authoring-packages)', () => {
    it('ignores the generated .types/ folder in the new .lumpcode/.gitignore, next to .cache/', async () => {
        const dirs = await createTempTestDirs({
            prefix: 'lump-scaffold-types-',
            remote: false,
            global: false,
            mkdirLocalConfig: false,
        });
        try {
            const result = await scaffoldLumpcodeProject({
                projectRoot: dirs.projectRoot,
                project: { projectName: 'my-app', primaryBranch: 'main' },
                local: { mode: 'shared' },
            });
            expect(result.success).toBe(true);
            const lines = (await fs.readFile(path.join(dirs.projectRoot, '.lumpcode', '.gitignore'), 'utf-8')).split('\n');
            expect(lines).toContain('/.cache/');
            expect(lines).toContain('/.types/');
            // .lumpcode/tsconfig.json is committed: never ignored.
            expect(lines.some((line) => line.includes('tsconfig'))).toBe(false);
        } finally {
            await removeTempTestDirs({ projectRoot: dirs.projectRoot });
        }
    });
});

describe('scaffoldLumpcodeProject — discovery worktree pool', () => {
    it('ignores /discovery/ next to /worktrees/ in the new .lumpcode/.gitignore', () => {
        const lines = LUMPCODE_GITIGNORE_BODY.split('\n');
        expect(lines).toContain('/worktrees/');
        expect(lines).toContain('/discovery/');
    });
});
