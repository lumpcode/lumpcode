import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { execGit } from '../execGit';
import { writeJsonFile } from '../writeJsonFile';
import { readCommittedProjectJson } from './main';

describe('readCommittedProjectJson', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'committed-project-json-', projectJson: { refreshCommand: 'echo main' } });
    });

    afterEach(async () => {
        await project.cleanup();
    });

    it('reads origin/<primary> while the main worktree holds another branch with another project.json', async () => {
        const { projectRoot, localConfigFolderPath } = project;
        execGit('switch -c feature', projectRoot);
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'project.json'),
            data: { projectName: 'other-name', refreshCommand: 'echo feature' },
        });
        execGit('commit -am "feature project.json"', projectRoot);

        const result = await readCommittedProjectJson({ projectRoot, primaryBranch: 'main' });
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data).toMatchObject({ projectName: EXECUTOR_TEST_PROJECT, refreshCommand: 'echo main' });
    });

    it('is a Failure when the file is missing at origin/<primary>', async () => {
        const { projectRoot } = project;
        execGit('rm -q .lumpcode/project.json', projectRoot);
        execGit('commit -m "drop project.json"', projectRoot);
        execGit('push origin main', projectRoot);
        execGit('fetch origin', projectRoot);

        const result = await readCommittedProjectJson({ projectRoot, primaryBranch: 'main' });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.data).toMatch(/origin\/main/);
    });

    it('is a Failure when the committed file is not valid JSON', async () => {
        const { projectRoot, localConfigFolderPath } = project;
        await fs.writeFile(path.join(localConfigFolderPath, 'project.json'), '{ not json', 'utf8');
        execGit('commit -am "broken project.json"', projectRoot);
        execGit('push origin main', projectRoot);

        const result = await readCommittedProjectJson({ projectRoot, primaryBranch: 'main' });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.data).toMatch(/Invalid JSON/);
    });

    it('is a Failure for an unknown primary branch', async () => {
        const result = await readCommittedProjectJson({ projectRoot: project.projectRoot, primaryBranch: 'nope' });
        expect(result.success).toBe(false);
    });
});
