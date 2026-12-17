import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { shellSingleQuote, type RunLumpInput, type SetupFn, type TeardownFn } from '@lumpcode/core';

import { atDirectory } from '../../atDirectory';
import { LUMP_BRANCH_PREFIX, LUMP_COMMIT_PREFIX } from '../../../consts';
import { jsConfigToRunLumpInput } from '../main';
import { createTempTestDirs, removeTempTestDirs } from '../../createTempTestDirs';
import { execGit } from '../../execGit';
import { initLocalGitRepo } from '../../initLocalGitRepo';
import {
    assertSuccess,
    DEFAULT_TEST_GLOBAL_CONFIG,
    DEFAULT_TEST_LOCAL_CONFIG,
    DEFAULT_TEST_PROJECT_BASE_BRANCH,
    DEFAULT_TEST_WORKSPACE,
    makeConfig,
    resolveJsConf,
    stubWorkflow,
} from './testHelpers';

describe('jsConfigToRunLumpInput', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should produce a valid RunLumpInput from a minimal config (baseBranch from projectBaseBranch)', async () => {
        const data = assertSuccess(await resolveJsConf({}));
        expect(data.baseBranch).toBe('main');
        expect(data.projectRoot).toBe('/tmp/project');
        expect(data.workflow).toBe(stubWorkflow);
        expect(typeof data.branchFn).toBe('function');
        expect(typeof data.getContextListFn).toBe('function');
        expect(typeof data.setupFn).toBe('function');
        expect(typeof data.teardownFn).toBe('function');
        expect(typeof data.setupWorkspaceFn).toBe('function');
        expect(typeof data.teardownWorkspaceFn).toBe('function');
    });

    it('should let lump-level baseBranch override projectBaseBranch', async () => {
        const data = assertSuccess(
            await resolveJsConf({ baseBranch: 'release/2.0' }, { projectBaseBranch: 'main' }),
        );
        expect(data.baseBranch).toBe('release/2.0');
    });

    describe('auto-generated setupWorkspaceFn / teardownWorkspaceFn', () => {
        it('dedicated without an execution worktree (lump-plan) shows the executor\'s switch in the worktree fixed for the branch', async () => {
            const data = assertSuccess(
                await resolveJsConf({ baseBranch: 'release/2.0' }, { executionWorkspacePath: '/wkspace', projectBaseBranch: 'main' }),
            );

            const setupOut = await data.setupWorkspaceFn!({
                baseBranch: 'release/2.0',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
            });
            const worktree = path.join(path.resolve('/wkspace'), '.lumpcode', 'worktrees', 'lump', 'foo', 'ctx');
            expect(setupOut.workspacePath).toBe(worktree);
            expect(setupOut.command).toBe(atDirectory(worktree, `git switch -C ${shellSingleQuote('lump/foo/ctx')} ${shellSingleQuote('origin/release/2.0')}`));
            expect(setupOut.command).not.toContain('worktree add');
            expect(await data.teardownWorkspaceFn!({
                baseBranch: 'release/2.0',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
                workspacePath: worktree,
            })).toBe('');
        });

        it('executionWorktreePath switches the executor\'s existing worktree in place and teardown leaves it', async () => {
            const worktree = '/wkspace/.lumpcode/worktrees/lump/foo/ctx';
            const data = assertSuccess(
                await resolveJsConf({}, { executionWorkspacePath: worktree, executionWorktreePath: worktree }),
            );
            const setupOut = await data.setupWorkspaceFn!({
                baseBranch: 'main',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
            });
            expect(setupOut.workspacePath).toBe(path.resolve(worktree));
            expect(setupOut.command).toContain(`git switch -C ${shellSingleQuote('lump/foo/ctx')} ${shellSingleQuote('origin/main')}`);
            expect(setupOut.command).not.toContain('worktree add');
            expect(await data.teardownWorkspaceFn!({
                baseBranch: 'main',
                branchName: 'lump/foo/ctx',
                contextList: [{ name: 'ctx', variables: {} }],
                workspacePath: worktree,
            })).toBe('');
        });
    });

    describe('gitCommitMessageFn', () => {
        it('should namespace commit messages with lumpName', async () => {
            const data = assertSuccess(await resolveJsConf({}, { lumpName: 'migrate-vue' }));
            expect(data.gitCommitMessageFn!({
                context: { name: 'button', variables: {} },
                lumpVariables: {},
                baseBranch: 'main',
            })).toBe(`${LUMP_COMMIT_PREFIX}migrate-vue - button`);
        });

        it('should resolve cross-lump dependsOn markers from lumpName/contextName', async () => {
            const data = assertSuccess(await resolveJsConf({}, { lumpName: 'consumer' }));
            expect(data.gitCommitMessageFn!({
                context: { name: 'depLump/README', variables: {} },
                lumpVariables: {},
                baseBranch: 'main',
            })).toBe(`${LUMP_COMMIT_PREFIX}depLump - README`);
        });
    });

    describe('keepHistory', () => {
        const ctx = { name: 'ctx', variables: {} };

        it('returns undefined when keepHistory is omitted', async () => {
            const data = assertSuccess(await resolveJsConf({}));
            expect(data.getKeepHistoryFilePathFn!(ctx)).toBeUndefined();
        });

        it('returns undefined when keepHistory is false', async () => {
            const data = assertSuccess(await resolveJsConf({ keepHistory: false }));
            expect(data.getKeepHistoryFilePathFn!(ctx)).toBeUndefined();
        });

        it('returns the per-context history path when keepHistory is true', async () => {
            const lumpName = 'my-lump';
            const data = assertSuccess(await resolveJsConf({ keepHistory: true }, { lumpName }));
            expect(data.getKeepHistoryFilePathFn!(ctx)).toBe(
                path.join('/tmp/project', '.lumpcode', 'lumps', lumpName, 'history', 'ctx.yaml'),
            );
        });
    });

    describe('branchFn resolution', () => {
        const branchFnInput = (contextName: string) => ({
            contextList: [{ name: contextName, variables: {} }],
            contextRunStateList: [{}],
            lumpVariables: {},
        });

        it('should use the branch name based on lumpName', async () => {
            const data = assertSuccess(await resolveJsConf(
                {},
                { lumpName: 'refactor' },
            ));
            expect(await data.branchFn(branchFnInput('header'))).toBe(`${LUMP_BRANCH_PREFIX}refactor/header`);
        });

        it('without branchSuffix (legacy path), names a multi-context branch with 8 characters of a fresh LumpExecution id, no hash', async () => {
            const data = assertSuccess(await resolveJsConf({}, { lumpName: 'refactor' }));
            const multiContextInput = {
                contextList: ['header', 'footer'].map((name) => ({ name, variables: {} })),
                contextRunStateList: [{}, {}],
                lumpVariables: {},
            };
            expect(await data.branchFn(multiContextInput)).toMatch(new RegExp(`^${LUMP_BRANCH_PREFIX}refactor/[a-z0-9]{8}$`));
        });

        it('with branchSuffix, returns lump/<lump>/<branchSuffix> whatever the context list', async () => {
            const data = assertSuccess(await resolveJsConf({}, { lumpName: 'refactor', branchSuffix: 'abcd1234' }));
            expect(await data.branchFn(branchFnInput('header'))).toBe(`${LUMP_BRANCH_PREFIX}refactor/abcd1234`);
            expect(await data.branchFn({
                contextList: ['a', 'b', 'c'].map((name) => ({ name, variables: {} })),
                contextRunStateList: [{}, {}, {}],
                lumpVariables: {},
            })).toBe(`${LUMP_BRANCH_PREFIX}refactor/abcd1234`);
        });
    });

    describe('passthrough fields', () => {
        it('should pass through optional RunLumpInput fields', async () => {
            const data = assertSuccess(await resolveJsConf({ numberOfContextsPerBranch: 3, verbose: true, lumpVariables: { framework: 'vue' } }));
            expect(data.numberOfContextsPerBranch).toBe(3);
            expect(data.lumpVariables).toEqual({ framework: 'vue' });
            expect('verbose' in data).toBe(false);
        });
    });

    describe('gated git fns', () => {
        it('spreads gitAddCommitFn + gitPushFn when gitLock is set', async () => {
            const result = await jsConfigToRunLumpInput({
                config: makeConfig({}),
                lumpName: 'my-lump',
                localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
                globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
                projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
                executionWorkspacePath: DEFAULT_TEST_WORKSPACE,
                gitLock: {
                    globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
                    gitCwd: DEFAULT_TEST_WORKSPACE,
                    lumpName: 'my-lump',
                    lockMode: 'fail',
                },
            });
            const data = assertSuccess(result);
            expect(typeof data.gitAddCommitFn).toBe('function');
            expect(typeof data.gitPushFn).toBe('function');
            expect('gitAddCommandFn' in data).toBe(false);
            expect('gitCommitCommandFn' in data).toBe(false);
            expect('gitPushCommandFn' in data).toBe(false);
        });

        it('omits gated git hooks when gitLock is unset', async () => {
            const data = assertSuccess(await resolveJsConf({}));
            expect(data.gitAddCommitFn).toBeUndefined();
            expect(data.gitPushFn).toBeUndefined();
        });
    });

    describe('skipCommitAndPush', () => {
        const commitMessage = 'LUMP: my-lump - ctx';
        const branchName = 'lump/my-lump/ctx';
        const context = { name: 'ctx', variables: {} };

        async function expectNoopGitPair(
            data: Pick<RunLumpInput, 'gitAddCommitFn' | 'gitPushFn'>,
            workspacePath: string,
        ) {
            expect(typeof data.gitAddCommitFn).toBe('function');
            expect(typeof data.gitPushFn).toBe('function');

            const addResult = await data.gitAddCommitFn!({
                baseBranch: 'main',
                branchName,
                workspacePath,
                context,
                commitMessage,
            });
            expect(addResult.success).toBe(true);
            if (!addResult.success) throw new Error('unreachable');
            expect(addResult.data).toBeUndefined();

            const pushResult = await data.gitPushFn!({
                baseBranch: 'main',
                branchName,
                workspacePath,
                contextList: [context],
            });
            expect(pushResult.success).toBe(true);
            if (!pushResult.success) throw new Error('unreachable');
            expect(pushResult.data).toBeUndefined();
        }

        it('strips the key from RunLumpInput and keeps gitCommitMessageFn', async () => {
            const data = assertSuccess(await resolveJsConf({ skipCommitAndPush: true }));
            expect('skipCommitAndPush' in data).toBe(false);
            expect(typeof data.gitCommitMessageFn).toBe('function');
        });

        it('dedicated without a git lock installs the no-op pair when true', async () => {
            const data = assertSuccess(await resolveJsConf(
                { skipCommitAndPush: true },
                { localConfig: { mode: 'dedicated', primaryBranch: 'main' } },
            ));
            await expectNoopGitPair(data, DEFAULT_TEST_WORKSPACE);
            expect(await data.branchFn({
                contextList: [context],
                contextRunStateList: [{}],
                lumpVariables: {},
            })).toContain(LUMP_BRANCH_PREFIX);

            const setupOut = await data.setupWorkspaceFn!({
                baseBranch: 'main',
                branchName,
                contextList: [context],
            });
            expect(setupOut.command).toContain(`git switch -C ${shellSingleQuote(branchName)}`);
        });

        it('false without a git lock omits both functions, matching omit', async () => {
            const data = assertSuccess(await resolveJsConf({ skipCommitAndPush: false }));
            expect(data.gitAddCommitFn).toBeUndefined();
            expect(data.gitPushFn).toBeUndefined();
            expect('skipCommitAndPush' in data).toBe(false);
        });

        describe('with a git repo', () => {
            let projectRoot: string;
            let globalConfigFolderPath: string;

            beforeEach(async () => {
                ({ projectRoot, globalConfigFolderPath } = await createTempTestDirs({
                    prefix: 'lump-jsconf-skip-git-',
                    remote: false,
                }));
                initLocalGitRepo({ cwd: projectRoot });
            });

            afterEach(async () => {
                await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
            });

            function gitLock() {
                return {
                    globalConfigFolderPath,
                    gitCwd: projectRoot,
                    lumpName: 'my-lump',
                    lockMode: 'fail' as const,
                };
            }

            it('dedicated with a git lock and true returns success(undefined) and does not commit', async () => {
                const data = assertSuccess(await jsConfigToRunLumpInput({
                    config: makeConfig({ skipCommitAndPush: true }),
                    lumpName: 'my-lump',
                    localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
                    globalConfigFolderPath,
                    projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
                    executionWorkspacePath: projectRoot,
                    localConfig: { mode: 'dedicated', primaryBranch: 'main' },
                    gitLock: gitLock(),
                }));

                await expectNoopGitPair(data, projectRoot);
                expect(execGit('log -1 --pretty=%s', projectRoot)).toBe('init');
                expect('skipCommitAndPush' in data).toBe(false);
            });

            it('false with a git lock still commits, matching omit', async () => {
                const data = assertSuccess(await jsConfigToRunLumpInput({
                    config: makeConfig({ skipCommitAndPush: false }),
                    lumpName: 'my-lump',
                    localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
                    globalConfigFolderPath,
                    projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
                    executionWorkspacePath: projectRoot,
                    localConfig: { mode: 'dedicated', primaryBranch: 'main' },
                    gitLock: gitLock(),
                }));

                expect(typeof data.gitAddCommitFn).toBe('function');
                expect(typeof data.gitPushFn).toBe('function');
                const addResult = await data.gitAddCommitFn!({
                    baseBranch: 'main',
                    branchName,
                    workspacePath: projectRoot,
                    context,
                    commitMessage,
                });
                expect(addResult.success).toBe(true);
                expect(execGit('log -1 --pretty=%s', projectRoot)).toBe(commitMessage);
            });

            it('shared with true stays a no-op and does not commit', async () => {
                const data = assertSuccess(await jsConfigToRunLumpInput({
                    config: makeConfig({ skipCommitAndPush: true }),
                    lumpName: 'my-lump',
                    localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
                    globalConfigFolderPath,
                    projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
                    executionWorkspacePath: projectRoot,
                    localConfig: { mode: 'shared', primaryBranch: 'main' },
                    gitLock: gitLock(),
                }));

                await expectNoopGitPair(data, projectRoot);
                expect(execGit('log -1 --pretty=%s', projectRoot)).toBe('init');
                expect('skipCommitAndPush' in data).toBe(false);
            });
        });
    });

    describe('project root resolution', () => {
        it('should derive projectRoot from localConfigFolderPath', async () => {
            const data = assertSuccess(
                await resolveJsConf({}, { localConfigFolderPath: '/home/user/project/.lumpcode' }),
            );
            expect(data.projectRoot).toBe('/home/user/project');
        });
    });

    describe('shared in-place walk (in-place-workspace)', () => {
        let projectRoot: string;
        let localConfigFolderPath: string;

        const sharedLocal = { mode: 'shared' as const, primaryBranch: 'main' };
        const workspaceInput = {
            baseBranch: 'main',
            branchName: 'make-my-new-lump',
            contextList: [{ name: 'ctx', variables: {} }],
        };

        beforeEach(async () => {
            ({ projectRoot, localConfigFolderPath } = await createTempTestDirs({
                prefix: 'lump-jsconf-shared-',
                remote: false,
                global: false,
            }));
            initLocalGitRepo({ cwd: projectRoot });
            execGit('checkout -b make-my-new-lump', projectRoot);
        });

        afterEach(async () => {
            await removeTempTestDirs({ projectRoot });
        });

        it('sets workspacePath to source and setup/teardown return no git', async () => {
            const data = assertSuccess(
                await resolveJsConf(
                    {},
                    {
                        localConfigFolderPath,
                        executionWorkspacePath: projectRoot,
                        localConfig: sharedLocal,
                    },
                ),
            );

            const setupOut = await data.setupWorkspaceFn!(workspaceInput);
            expect(setupOut.workspacePath).toBe(path.resolve(projectRoot));
            expect(setupOut.command ?? '').not.toMatch(/\bgit\b/);

            const teardownCmd = await data.teardownWorkspaceFn!({
                ...workspaceInput,
                workspacePath: projectRoot,
            });
            expect(teardownCmd ?? '').not.toMatch(/\bgit\b/);
        });

        it('branchFn returns the current branch name, not lump/…', async () => {
            const data = assertSuccess(
                await resolveJsConf(
                    {},
                    {
                        lumpName: 'refactor',
                        localConfigFolderPath,
                        executionWorkspacePath: projectRoot,
                        localConfig: sharedLocal,
                    },
                ),
            );

            expect(await data.branchFn({
                contextList: [{ name: 'header', variables: {} }],
                contextRunStateList: [{}],
                lumpVariables: {},
            })).toBe('make-my-new-lump');
            expect(await data.branchFn({
                contextList: [{ name: 'header', variables: {} }],
                contextRunStateList: [{}],
                lumpVariables: {},
            })).not.toContain(LUMP_BRANCH_PREFIX);
        });

        it('gitAddCommitFn and gitPushFn no-op with success(undefined)', async () => {
            const data = assertSuccess(
                await jsConfigToRunLumpInput({
                    config: makeConfig({}),
                    lumpName: 'my-lump',
                    localConfigFolderPath,
                    globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
                    projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
                    executionWorkspacePath: projectRoot,
                    localConfig: sharedLocal,
                    gitLock: {
                        globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
                        gitCwd: projectRoot,
                        lumpName: 'my-lump',
                        lockMode: 'fail',
                    },
                }),
            );

            expect(typeof data.gitAddCommitFn).toBe('function');
            expect(typeof data.gitPushFn).toBe('function');

            const addResult = await data.gitAddCommitFn!({
                baseBranch: 'main',
                branchName: 'make-my-new-lump',
                workspacePath: projectRoot,
                context: { name: 'ctx', variables: {} },
                commitMessage: 'LUMP:my-lump - ctx',
            });
            expect(addResult.success).toBe(true);
            if (!addResult.success) throw new Error('unreachable');
            expect(addResult.data).toBeUndefined();

            const pushResult = await data.gitPushFn!({
                baseBranch: 'main',
                branchName: 'make-my-new-lump',
                workspacePath: projectRoot,
                contextList: [{ name: 'ctx', variables: {} }],
            });
            expect(pushResult.success).toBe(true);
            if (!pushResult.success) throw new Error('unreachable');
            expect(pushResult.data).toBeUndefined();

            expect(execGit('log -1 --pretty=%s', projectRoot)).not.toBe('LUMP:my-lump - ctx');
        });
    });
});
