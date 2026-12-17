import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { shellSingleQuote } from '@lumpcode/core';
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

    describe('dedicated without an execution worktree (lump-plan)', () => {
        it('setup is the executor\'s switch, in the worktree the planner fixes for the branch', async () => {
            const { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({ executionWorkspacePath, mode: 'dedicated' });
            const branchName = 'lump/foo/ctx';
            const out = await setupWorkspaceFn({
                baseBranch: 'main',
                branchName,
                contextList: [{ name: 'ctx', variables: {} }],
            });
            const expected = lumpWorktreePath({ executionWorkspacePath: path.resolve(executionWorkspacePath), branchName });
            expect(out.workspacePath).toBe(expected);
            expect(out.command).toBe(`cd ${shellSingleQuote(expected)} && git switch -C ${shellSingleQuote(branchName)} ${shellSingleQuote('origin/main')}`);
            expect(out.command).not.toContain('worktree add');
            expect(out.command).not.toContain(`cd '${executionWorkspacePath}'`);
            expect(await teardownWorkspaceFn({ baseBranch: 'main', branchName, contextList: [], workspacePath: expected })).toBe('');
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
    });
});
