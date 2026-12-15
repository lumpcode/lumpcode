import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execAsync, shellSingleQuote } from '@lumpcode/core';
import { shellBestEffort } from '../shellBestEffort';
import { makeLumpWorkspaceFns } from './main';
import { lumpWorktreePath } from '../getLumpWorktreePath';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';

describe('makeLumpWorkspaceFns', () => {
    const executionWorkspacePath = '/wk';

    describe('execution worktree (executor)', () => {
        it('setup switches the worktree in place without a lock context, teardown leaves it', async () => {
            const { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath,
                projectBaseBranch: 'main',
                executionWorktreePath: '/wk/.lumpcode/worktrees/lump/foo/ctx',
            });
            const out = await setupWorkspaceFn({
                baseBranch: 'feature/x',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
            });
            expect(out.workspacePath).toBe(path.resolve('/wk/.lumpcode/worktrees/lump/foo/ctx'));
            expect(out.command).toContain(`git switch -C ${shellSingleQuote('lump/foo/ctx')} ${shellSingleQuote('origin/feature/x')}`);
            expect(out.command).not.toContain('worktree add');
            const teardown = await teardownWorkspaceFn({
                baseBranch: 'feature/x',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
                workspacePath: out.workspacePath,
            });
            expect(teardown).toBe('');
        });
    });

    describe('legacy worktree flavor (daemon, today\'s run)', () => {
        it('setup returns nested branch workspace path mirroring branch segments', async () => {
            const { setupWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath,
                projectBaseBranch: 'main',
            });
            const branchName = 'lump/foo/ctx';
            const out = await setupWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
            });
            const expectedBranchWorkspace = lumpWorktreePath({
                executionWorkspacePath: path.resolve(executionWorkspacePath),
                branchName,
            });
            expect(out.workspacePath).toBe(expectedBranchWorkspace);
            expect(out.command).toMatch(/^cd '/);
            expect(out.command).toContain(`cd '${executionWorkspacePath}'`);
            expect(out.command).toContain(`worktree add -B ${shellSingleQuote(branchName)}`);
            expect(out.command).toContain(shellSingleQuote('origin/main'));
            if (process.platform === 'win32') {
                expect(out.command).toContain('if exist');
                expect(out.command).toContain('rmdir /s /q');
            } else {
                expect(out.command).toContain('rm -rf');
            }
            expect(out.command).toContain(`'${expectedBranchWorkspace}'`);
            expect(out.command).not.toContain('git push --delete');
            expect(out.command).not.toContain('git -C');
        });

        it('teardown removes worktree via cd to execution workspace', async () => {
            const { teardownWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath,
                projectBaseBranch: 'main',
            });
            const branchName = 'lump/foo/ctx';
            const branchWorkspacePath = lumpWorktreePath({
                executionWorkspacePath: path.resolve(executionWorkspacePath),
                branchName,
            });
            const cmd = await teardownWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
                workspacePath: branchWorkspacePath,
            });
            expect(cmd).toContain(`cd '${executionWorkspacePath}'`);
            expect(cmd).toContain('worktree remove --force');
            expect(cmd).toContain(`'${branchWorkspacePath}'`);
            expect(cmd).not.toContain('git -C');
        });

        it('teardown uses lump resolved baseBranch for worktree switch-back', async () => {
            const { teardownWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath,
                projectBaseBranch: 'main',
                lumpBaseBranch: 'ver/0.0.9',
            });
            const branchName = 'lump/foo/ctx';
            const branchWorkspacePath = lumpWorktreePath({
                executionWorkspacePath: path.resolve(executionWorkspacePath),
                branchName,
            });
            const cmd = await teardownWorkspaceFn({
                baseBranch: 'ver/0.0.9',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
                workspacePath: branchWorkspacePath,
            });
            expect(cmd).toContain(`git switch ${shellSingleQuote('ver/0.0.9')}`);
            expect(cmd).not.toContain(`git switch ${shellSingleQuote('main')}`);
        });
    });

    describe('git repo integration', () => {
        let gitExecutionWorkspacePath: string;
        let remoteDir: string;

        beforeEach(async () => {
            ({ projectRoot: gitExecutionWorkspacePath, remoteDir } = await createTempTestDirs({ prefix: 'lump-wt-int-', global: false, mkdirLocalConfig: false }));

            initBareRemoteAndCheckout({ projectRoot: gitExecutionWorkspacePath, remoteDir });
        });

        afterEach(async () => {
            await removeTempTestDirs({ projectRoot: gitExecutionWorkspacePath, remoteDir });
        });

        it('execution worktree setup runs git switch -C <branch> origin/<base> in place under the git lock, then afterSwitch; teardown leaves the worktree', async () => {
            const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-wt-global-'));
            const worktreePath = path.join(gitExecutionWorkspacePath, '.lumpcode', 'worktrees', 'lump', 'test', 'ctx');
            execGit(`worktree add --detach --lock ${worktreePath} HEAD`, gitExecutionWorkspacePath);
            const events: string[] = [];
            try {
                const { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
                    executionWorkspacePath: worktreePath,
                    projectBaseBranch: 'main',
                    executionWorktreePath: worktreePath,
                    afterExecutionWorktreeSwitch: async () => {
                        events.push(`after:${execGit('branch --show-current', worktreePath)}`);
                    },
                    gitLock: { globalConfigFolderPath, gitCwd: gitExecutionWorkspacePath, lumpName: 'test', lockMode: 'wait' },
                });
                const out = await setupWorkspaceFn({
                    baseBranch: 'main',
                    branchName: 'lump/test/ctx',
                    contextList: [{ name: 'ctx', variables: {} }],
                });
                expect(out.command).toBe('');
                expect(out.workspacePath).toBe(worktreePath);
                expect(execGit('branch --show-current', worktreePath)).toBe('lump/test/ctx');
                expect(execGit('rev-parse HEAD', worktreePath)).toBe(execGit('rev-parse origin/main', gitExecutionWorkspacePath));
                expect(events).toEqual(['after:lump/test/ctx']);

                await teardownWorkspaceFn({
                    baseBranch: 'main',
                    branchName: 'lump/test/ctx',
                    contextList: [{ name: 'ctx', variables: {} }],
                    workspacePath: worktreePath,
                });
                await expect(fs.access(worktreePath)).resolves.toBeUndefined();
                expect(execGit('worktree list --porcelain', gitExecutionWorkspacePath)).toContain('locked');
            } finally {
                await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
            }
        });

        it('worktree strategy creates linked worktree and teardown removes it', async () => {
            const branchName = 'lump/test/ctx';
            const { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath: gitExecutionWorkspacePath,
                projectBaseBranch: 'main',
            });

            const setupOut = await setupWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
            });
            const branchWorkspacePath = setupOut.workspacePath;

            const outerCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-wt-outer-'));
            try {
                const setupResult = await execAsync(setupOut.command, { cwd: outerCwd });
                expect(setupResult.success).toBe(true);

                const wtPath = lumpWorktreePath({ executionWorkspacePath: gitExecutionWorkspacePath, branchName });
                await expect(fs.access(wtPath)).resolves.toBeUndefined();

                const teardownCmd = await teardownWorkspaceFn({
                    baseBranch: 'main',
                    branchName,
                    contextList: [{ name: 'ctx', variables: {} }],
                    workspacePath: branchWorkspacePath,
                });
                const teardownResult = await execAsync(teardownCmd, { cwd: branchWorkspacePath });
                expect(teardownResult.success).toBe(true);

                await expect(fs.access(wtPath)).rejects.toThrow();
            } finally {
                await fs.rm(outerCwd, { recursive: true, force: true });
            }
        });

        it('worktree setup recreates after stale worktree directory is left behind', async () => {
            const branchName = 'lump/test/stale';
            const branchWorkspacePath = lumpWorktreePath({
                executionWorkspacePath: gitExecutionWorkspacePath,
                branchName,
            });
            await fs.mkdir(branchWorkspacePath, { recursive: true });
            await fs.writeFile(path.join(branchWorkspacePath, 'stale.txt'), 'leftover', 'utf-8');

            const { setupWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath: gitExecutionWorkspacePath,
                projectBaseBranch: 'main',
            });
            const setupOut = await setupWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
            });

            const result = await execAsync(setupOut.command, { cwd: gitExecutionWorkspacePath });
            expect(result.success).toBe(true);
            await expect(fs.access(branchWorkspacePath)).resolves.toBeUndefined();
        });

        it('worktree branch workspace can commit and push a marker file to the bare remote', async () => {
            const branchName = 'lump/wtLump/README';
            const markerRelPath = '.lumpcode/e2e-markers/wtLump/README.done';
            const { setupWorkspaceFn } = makeLumpWorkspaceFns({
                executionWorkspacePath: gitExecutionWorkspacePath,
                projectBaseBranch: 'main',
            });
            const setupOut = await setupWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'README', variables: {} }],
            });
            const branchWorkspacePath = setupOut.workspacePath;

            const setupResult = await execAsync(setupOut.command, { cwd: gitExecutionWorkspacePath });
            expect(setupResult.success).toBe(true);

            const markerDir = path.dirname(path.join(branchWorkspacePath, markerRelPath));
            await fs.mkdir(markerDir, { recursive: true });
            await fs.writeFile(path.join(branchWorkspacePath, markerRelPath), '', 'utf-8');

            expect((await execAsync('git add .', { cwd: branchWorkspacePath })).success).toBe(true);
            expect((await execAsync('git commit -m "LUMP:README"', { cwd: branchWorkspacePath })).success).toBe(true);
            expect(
                (await execAsync(`git push origin ${shellSingleQuote(branchName)}`, { cwd: branchWorkspacePath })).success,
            ).toBe(true);

            expect(() => execGit(`show ${branchName}:${markerRelPath}`, remoteDir)).not.toThrow();
        });
    });
});
