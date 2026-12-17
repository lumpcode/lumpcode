import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import * as core from '@lumpcode/core';

import { noopLogger } from '../noopLogger';
import { acquireWorkspacePathLock } from '../workspacePathLock';
import {
    runLumpFromJsConfig,
    runLumpFromJsConfigFailureMessage,
} from './main';
import type { LumpJsConfig } from '../../types';
import { createLumpWorkBranch } from '../../testing';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { writeJsonFile } from '../writeJsonFile';

vi.mock('@lumpcode/core', async () => {
    const actual = await vi.importActual<typeof core>('@lumpcode/core');
    return {
        ...actual,
        runLump: vi.fn(),
    };
});

describe('runLumpFromJsConfig', () => {
    let projectRoot: string;
    let remoteDir: string;
    let localConfigFolderPath: string;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-from-js-' }));
        // runLumpFromJsConfig serves shared mode only (dedicated runs go through `lumpcode run`).
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode: 'shared', primaryBranch: 'main' } });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-from-js-test' } });

        initBareRemoteAndCheckout({ projectRoot, remoteDir });

        vi.mocked(core.runLump).mockReset();
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
    });

    function makeJsConfig(overrides: Partial<LumpJsConfig> = {}): LumpJsConfig {
        return {
            projectRoot,
            getContextListFn: () => [{ name: 'ctx1', variables: {} }],
            command: () => ({ executable: 'echo', args: ['hi'] }),
            workflow: async ({ agent }) => { await agent.prompt('do thing'); },
            ...overrides,
        } as LumpJsConfig;
    }

    function callRunLumpFromJsConfig(
        jsConfig: LumpJsConfig,
        overrides: Partial<Parameters<typeof runLumpFromJsConfig>[0]> = {},
    ) {
        return runLumpFromJsConfig({
            jsConfig,
            lumpName: 'my-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            sourceProjectRoot: projectRoot,
            logger: noopLogger,
            ...overrides,
        });
    }

    const defaultSetupInput = {
        baseBranch: 'main',
        branchName: 'lump/my-lump/ctx1',
        contextList: [{ name: 'ctx1', variables: {} }],
    };

    function mockRunLumpInvokingSetup(
        runResult: core.RunLumpOutput = {
            result: {
                branchName: 'lump/my-lump/ctx1',
                contextNames: ['ctx1'],
                contextRunStateList: [],
            },
        } as unknown as core.RunLumpOutput,
    ) {
        vi.mocked(core.runLump).mockImplementation(async (runInput) => {
            await runInput.setupWorkspaceFn!(defaultSetupInput);
            return core.success(runResult);
        });
    }

    it('does not acquire locks when core returns early with no work', async () => {
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: {
                    updatedGroupStatusRecord: { data: {} },
                    branchName: '',
                    contextNames: [],
                    contextRunStateList: [],
                },
            } as unknown as core.RunLumpOutput),
        );
        await callRunLumpFromJsConfig(makeJsConfig({}));

        const locksDir = path.join(globalConfigFolderPath, 'workspace-path-locks');
        await expect(fs.access(locksDir)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('releases its path lock after the run', async () => {
        mockRunLumpInvokingSetup();

        const result = await callRunLumpFromJsConfig(makeJsConfig({}));

        expect(result.success).toBe(true);

        const locksDir = path.join(globalConfigFolderPath, 'workspace-path-locks');
        const lockFiles = await fs.readdir(locksDir).catch(() => []);
        expect(lockFiles.filter((f) => f.endsWith('.lock'))).toHaveLength(0);
    });

    it('proceeds to runLump in shared mode when discoveryBranch is unlisted', async () => {
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: {
                    branchName: 'some-branch',
                    contextNames: ['ctx1'],
                    contextRunStateList: [],
                },
            } as unknown as core.RunLumpOutput),
        );

        const result = await callRunLumpFromJsConfig(makeJsConfig({ discoveryBranch: 'ver/0.0.7' }));

        expect(result.success).toBe(true);
        expect(core.runLump).toHaveBeenCalled();
    });

    /**
     * in-place-workspace — shared walk is this checkout / this branch.
     * Unskip when assertSharedRunHead, no-copy workspace, and git no-ops land.
     */
    describe('shared in-place walk (in-place-workspace)', () => {
        const onBaseWarning = (resolvedBaseBranch: string) =>
            `You are on the execution base (${resolvedBaseBranch}). A LUMP commit you accept, then push, will mark contexts finished on origin/${resolvedBaseBranch}.`;

        beforeEach(async () => {
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'shared', primaryBranch: 'main' },
            });
        });

        it('does not create project-copies when setup is invoked', async () => {
            mockRunLumpInvokingSetup();

            const result = await callRunLumpFromJsConfig(makeJsConfig({}));

            expect(result.success).toBe(true);
            await expect(fs.access(path.join(globalConfigFolderPath, 'project-copies'))).rejects.toMatchObject({
                code: 'ENOENT',
            });
        });

        it('uses sourceProjectRoot as workspacePath and leaves a dirty tree', async () => {
            const dirtyPath = path.join(projectRoot, 'DIRTY.txt');
            await fs.writeFile(dirtyPath, 'still here\n', 'utf-8');
            execGit('checkout -b make-my-new-lump', projectRoot);

            vi.mocked(core.runLump).mockImplementation(async (runInput) => {
                expect(runInput.projectRoot).toBe(projectRoot);
                const setup = await runInput.setupWorkspaceFn!({
                    baseBranch: 'main',
                    branchName: 'make-my-new-lump',
                    contextList: [{ name: 'ctx1', variables: {} }],
                });
                expect(setup.workspacePath).toBe(path.resolve(projectRoot));
                expect(setup.command ?? '').not.toMatch(/\bgit\b/);
                return core.success({
                    result: {
                        branchName: 'make-my-new-lump',
                        contextNames: ['ctx1'],
                        contextRunStateList: [],
                    },
                } as unknown as core.RunLumpOutput);
            });

            const result = await callRunLumpFromJsConfig(makeJsConfig({}));

            expect(result.success).toBe(true);
            expect(await fs.readFile(dirtyPath, 'utf-8')).toBe('still here\n');
            expect(execGit('rev-parse --abbrev-ref HEAD', projectRoot)).toBe('make-my-new-lump');
            expect(execGit('branch --list "lump/*"', projectRoot)).toBe('');
        });

        it('fails detached HEAD before the agent with detachedHead', async () => {
            execGit('checkout --detach', projectRoot);
            mockRunLumpInvokingSetup();

            const result = await callRunLumpFromJsConfig(makeJsConfig({}));

            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(runLumpFromJsConfigFailureMessage(result.data)).toBe(
                'Not on a branch. Shared run needs a named branch.',
            );
            expect((result.data as { code?: string }).code).toBe('detachedHead');
            expect(core.runLump).not.toHaveBeenCalled();
        });

        it('warns once when HEAD equals resolvedBaseBranch and still runs', async () => {
            const warnCalls: string[] = [];
            const logger = {
                ...noopLogger,
                warn: (message: string) => {
                    warnCalls.push(message);
                },
                child: () => logger,
            };
            vi.mocked(core.runLump).mockResolvedValue(
                core.success({
                    result: {
                        branchName: 'main',
                        contextNames: ['ctx1'],
                        contextRunStateList: [],
                    },
                } as unknown as core.RunLumpOutput),
            );

            const result = await callRunLumpFromJsConfig(makeJsConfig({}), { logger });

            expect(result.success).toBe(true);
            expect(warnCalls.filter((message) => message === onBaseWarning('main'))).toHaveLength(1);
            expect(core.runLump).toHaveBeenCalledOnce();
        });

        it('does not skip for tooManyOpenBranches in shared mode', async () => {
            createLumpWorkBranch({ projectRoot, lumpName: 'my-lump', contextName: 'ctx-a' });
            createLumpWorkBranch({ projectRoot, lumpName: 'my-lump', contextName: 'ctx-b' });
            vi.mocked(core.runLump).mockResolvedValue(
                core.success({
                    result: {
                        branchName: 'make-my-new-lump',
                        contextNames: ['ctx1'],
                        contextRunStateList: [],
                    },
                } as unknown as core.RunLumpOutput),
            );

            const result = await callRunLumpFromJsConfig(
                makeJsConfig({ maximumNumberOfConcurrentBranches: 2 }),
            );

            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.skipped).toBe(false);
            expect(core.runLump).toHaveBeenCalledOnce();
        });

        it('injects gitAddCommitFn / gitPushFn no-ops (no auto commit)', async () => {
            execGit('checkout -b make-my-new-lump', projectRoot);
            vi.mocked(core.runLump).mockImplementation(async (runInput) => {
                expect(typeof runInput.gitAddCommitFn).toBe('function');
                expect(typeof runInput.gitPushFn).toBe('function');
                const add = await runInput.gitAddCommitFn!({
                    baseBranch: 'main',
                    branchName: 'make-my-new-lump',
                    workspacePath: projectRoot,
                    context: { name: 'ctx1', variables: {} },
                    commitMessage: 'LUMP:my-lump - ctx1',
                });
                expect(add.success).toBe(true);
                if (!add.success) throw new Error('unreachable');
                expect(add.data).toBeUndefined();
                const push = await runInput.gitPushFn!({
                    baseBranch: 'main',
                    branchName: 'make-my-new-lump',
                    workspacePath: projectRoot,
                    contextList: [{ name: 'ctx1', variables: {} }],
                });
                expect(push.success).toBe(true);
                if (!push.success) throw new Error('unreachable');
                expect(push.data).toBeUndefined();
                return core.success({
                    result: {
                        branchName: 'make-my-new-lump',
                        contextNames: ['ctx1'],
                        contextRunStateList: [],
                    },
                } as unknown as core.RunLumpOutput);
            });

            const result = await callRunLumpFromJsConfig(makeJsConfig({}));

            expect(result.success).toBe(true);
            expect(execGit('log -1 --pretty=%s', projectRoot)).not.toBe('LUMP:my-lump - ctx1');
        });
    });

    it('waits for the workspace path lock (no fail mode)', async () => {
        const held = await acquireWorkspacePathLock({
            globalConfigFolderPath,
            workspacePath: projectRoot,
            lumpName: 'holder',
            mode: 'fail',
        });
        expect(held.success).toBe(true);
        if (!held.success) throw new Error('unreachable');

        let setupEntered = false;
        vi.mocked(core.runLump).mockImplementation(async (runInput) => {
            setupEntered = true;
            await runInput.setupWorkspaceFn!(defaultSetupInput);
            return core.success({
                result: {
                    branchName: 'lump/my-lump/ctx1',
                    contextNames: ['ctx1'],
                    contextRunStateList: [],
                },
            } as unknown as core.RunLumpOutput);
        });

        const waiterPromise = callRunLumpFromJsConfig(makeJsConfig({}));
        await vi.waitFor(() => {
            expect(setupEntered).toBe(true);
        });
        await held.data();
        const waiter = await waiterPromise;

        expect(waiter.success).toBe(true);
        expect(core.runLump).toHaveBeenCalledOnce();
    });

    it('C1: warns when runLump fails with workspaceTeardownFailed', async () => {
        const warnCalls: string[] = [];
        const logger = {
            ...noopLogger,
            warn: (message: string) => {
                warnCalls.push(message);
            },
            child: () => logger,
        };

        vi.mocked(core.runLump).mockResolvedValue(
            core.failure({
                message: 'Failed to teardown the workspace: boom',
                reason: 'workspaceTeardownFailed',
            } as { message: string }),
        );

        const result = await callRunLumpFromJsConfig(makeJsConfig({}), { logger });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.kind).toBe('message');
        }
        expect(
            warnCalls.some(
                (message) =>
                    /teardown/i.test(message)
                    && /already (succeeded|pushed)|usually already/i.test(message),
            ),
        ).toBe(true);
    });

    it('C2: does not warn the workspace-teardown message on aborted', async () => {
        const warnCalls: string[] = [];
        const logger = {
            ...noopLogger,
            warn: (message: string) => {
                warnCalls.push(message);
            },
            child: () => logger,
        };

        vi.mocked(core.runLump).mockResolvedValue(
            core.failure({
                message: 'Failed to run the command: boom',
                reason: 'aborted',
            } as { message: string }),
        );

        const result = await callRunLumpFromJsConfig(makeJsConfig({}), { logger });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.kind).toBe('message');
        }
        expect(
            warnCalls.some(
                (message) =>
                    /teardown/i.test(message)
                    && /already (succeeded|pushed)|usually already/i.test(message),
            ),
        ).toBe(false);
    });

    it('C3: failure without reason stays message Failure with no workspace-teardown warn', async () => {
        const warnCalls: string[] = [];
        const logger = {
            ...noopLogger,
            warn: (message: string) => {
                warnCalls.push(message);
            },
            child: () => logger,
        };

        vi.mocked(core.runLump).mockResolvedValue(
            core.failure({ message: 'something went wrong' }),
        );

        const result = await callRunLumpFromJsConfig(makeJsConfig({}), { logger });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.kind).toBe('message');
        }
        expect(
            warnCalls.some(
                (message) =>
                    /teardown/i.test(message)
                    && /already (succeeded|pushed)|usually already/i.test(message),
            ),
        ).toBe(false);
    });
});
