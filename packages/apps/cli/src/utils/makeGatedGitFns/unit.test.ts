import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { acquireGitCommonDirLock } from '../gitCommonDirLock';
import { makeGatedGitFns } from './main';

function initTestGitRepo(projectRoot: string) {
    execSync(
        'git init && git config user.email "test@test.com" && git config user.name "Test" && git commit --allow-empty -m "init"',
        { cwd: projectRoot, stdio: 'pipe' },
    );
}

describe('makeGatedGitFns', () => {
    let globalConfigFolderPath: string;
    let projectRoot: string;

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'gated-git-global-'));
        projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gated-git-repo-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        await fs.rm(projectRoot, { recursive: true, force: true });
    });

    it('runs locked add then commit and returns success(undefined)', async () => {
        const { gitAddCommitFn } = makeGatedGitFns({
            gitLock: {
                globalConfigFolderPath,
                gitCwd: projectRoot,
                lumpName: 'test-lump',
                lockMode: 'fail',
            },
        });

        const result = await gitAddCommitFn({
            baseBranch: 'main',
            branchName: 'lump/test/ctx',
            workspacePath: projectRoot,
            context: { name: 'ctx', variables: {} },
            commitMessage: 'LUMP:ctx',
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data).toBeUndefined();

        const log = execSync('git log -1 --pretty=%s', { cwd: projectRoot, encoding: 'utf8' }).trim();
        expect(log).toBe('LUMP:ctx');
    });

    it('returns failure (no throw) when commit cannot run', async () => {
        const { gitAddCommitFn } = makeGatedGitFns({
            gitLock: {
                globalConfigFolderPath,
                gitCwd: projectRoot,
                lumpName: 'test-lump',
                lockMode: 'fail',
            },
        });

        // Invalid workspace forces exec failure inside the lock.
        const result = await gitAddCommitFn({
            baseBranch: 'main',
            branchName: 'lump/test/ctx',
            workspacePath: path.join(projectRoot, 'missing-dir'),
            context: { name: 'ctx', variables: {} },
            commitMessage: 'LUMP:ctx',
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(typeof result.data).toBe('string');
        expect(result.data.length).toBeGreaterThan(0);
    });

    // push-per-context: unskip in the impl stage.
    describe('gitDiscardFn', () => {
        const gitLock = () => ({ globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'test-lump', lockMode: 'fail' as const });
        const discardInput = (workspacePath: string) => ({
            baseBranch: 'main',
            branchName: 'lump/test/ctx',
            workspacePath,
            context: { name: 'ctx', variables: {} },
            contextResults: [],
        });

        async function dirtyTree() {
            await fs.writeFile(path.join(projectRoot, '.gitignore'), 'ignored.txt\n');
            await fs.writeFile(path.join(projectRoot, 'tracked.txt'), 'base\n');
            execSync('git add . && git commit -m base', { cwd: projectRoot, stdio: 'pipe' });
            await fs.writeFile(path.join(projectRoot, 'tracked.txt'), 'edited\n');
            await fs.writeFile(path.join(projectRoot, 'untracked.txt'), 'new');
            await fs.mkdir(path.join(projectRoot, 'untracked-dir'));
            await fs.writeFile(path.join(projectRoot, 'untracked-dir', 'file.txt'), 'new');
            await fs.writeFile(path.join(projectRoot, 'ignored.txt'), 'built');
        }

        it('resets tracked edits, removes untracked files and directories, keeps ignored files', async () => {
            await dirtyTree();
            const { gitDiscardFn } = makeGatedGitFns({ gitLock: gitLock() });

            const result = await gitDiscardFn(discardInput(projectRoot));

            expect(result).toEqual({ success: true, data: undefined });
            expect(await fs.readFile(path.join(projectRoot, 'tracked.txt'), 'utf8')).toBe('base\n');
            await expect(fs.access(path.join(projectRoot, 'untracked.txt'))).rejects.toThrow();
            await expect(fs.access(path.join(projectRoot, 'untracked-dir'))).rejects.toThrow();
            expect(await fs.readFile(path.join(projectRoot, 'ignored.txt'), 'utf8')).toBe('built');
            expect(execSync('git log -1 --pretty=%s', { cwd: projectRoot, encoding: 'utf8' }).trim()).toBe('base');
        });

        it('resets to headBeforeContext: a commit the context made itself is dropped', async () => {
            await dirtyTree();
            const start = execSync('git rev-parse HEAD', { cwd: projectRoot, encoding: 'utf8' }).trim();
            execSync('git add tracked.txt && git commit -m by-the-agent', { cwd: projectRoot, stdio: 'pipe' });
            const { gitDiscardFn } = makeGatedGitFns({ gitLock: gitLock() });

            const result = await gitDiscardFn({ ...discardInput(projectRoot), headBeforeContext: start });

            expect(result).toEqual({ success: true, data: undefined });
            expect(execSync('git rev-parse HEAD', { cwd: projectRoot, encoding: 'utf8' }).trim()).toBe(start);
            expect(await fs.readFile(path.join(projectRoot, 'tracked.txt'), 'utf8')).toBe('base\n');
            expect(await fs.readFile(path.join(projectRoot, 'ignored.txt'), 'utf8')).toBe('built');
        });

        it('runs under the git lock: a held lock fails it and leaves the tree as is', async () => {
            await dirtyTree();
            const held = await acquireGitCommonDirLock({ ...gitLock(), lumpName: 'other-lump' });
            if (!held.success) throw new Error('the test could not take the git lock');
            try {
                const { gitDiscardFn } = makeGatedGitFns({ gitLock: gitLock() });
                const result = await gitDiscardFn(discardInput(projectRoot));
                expect(result.success).toBe(false);
                expect(await fs.readFile(path.join(projectRoot, 'tracked.txt'), 'utf8')).toBe('edited\n');
            } finally {
                await held.data();
            }
        });

        it('returns failure (no throw) outside a git repo', async () => {
            const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'gated-git-outside-'));
            try {
                const { gitDiscardFn } = makeGatedGitFns({ gitLock: { ...gitLock(), gitCwd: outside } });
                const result = await gitDiscardFn(discardInput(outside));
                expect(result.success).toBe(false);
                if (result.success) throw new Error('unreachable');
                expect(result.data.length).toBeGreaterThan(0);
            } finally {
                await fs.rm(outside, { recursive: true, force: true });
            }
        });
    });
});
