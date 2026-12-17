import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';

import type { BranchFn, WorkflowFn } from '../../types';
import { failure, success } from '../../utils';
import { runLump } from './main';

const stubBranchFn: BranchFn = async () => 'lump/test/ctx';
const okWorkflow: WorkflowFn = async () => undefined;

function initTestGitRepo(projectRoot: string) {
    execSync(
        'git init && git config user.email "test@test.com" && git config user.name "Test" && git commit --allow-empty -m "init"',
        { cwd: projectRoot, stdio: 'pipe' },
    );
}

describe('runLump failure reason preservation (R1/R2)', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'run-lump-reason-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    it('R1: propagates aborted when rewriting the run message', async () => {
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            getContextListFn: async () => [{ name: 'ctx', variables: {} }],
            workflow: okWorkflow,
            signal: AbortSignal.abort(),
            setupFn: async () => ({ contextRunState: {} }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(
                /Error in runLump: Failed to run the context list\. Original Error: Process aborted/i,
            );
            expect((result.data as { reason?: string }).reason).toBe('aborted');
        }
    });

    it('R2: propagates workspaceTeardownFailed when rewriting run message', async () => {
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            getContextListFn: async () => [{ name: 'ctx', variables: {} }],
            workflow: okWorkflow,
            setupFn: async () => ({ contextRunState: {} }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => 'exit 1',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(
                /Error in runLump: Failed to run the context list\. Original Error:.*teardown/i,
            );
            expect((result.data as { reason?: string }).reason).toBe('workspaceTeardownFailed');
        }
    });

    it('R3: propagates gitAddCommitFailed when rewriting run message', async () => {
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            getContextListFn: async () => [{ name: 'ctx', variables: {} }],
            workflow: okWorkflow,
            setupFn: async () => ({ contextRunState: {} }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => failure('lock busy'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(
                /Error in runLump: Failed to run the context list\. Original Error:.*Failed to add and commit for context ctx: lock busy/i,
            );
            expect((result.data as { reason?: string }).reason).toBe('gitAddCommitFailed');
        }
    });

    it('runs the named context and skips a better-priority neighbor', async () => {
        const ran: string[] = [];
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            contextName: 'later',
            numberOfContextsPerBranch: 1,
            getContextListFn: async () => [
                { name: 'sooner', variables: {}, options: { priority: 0 } },
                { name: 'later', variables: {}, options: { priority: 5 } },
            ],
            workflow: async ({ context }) => {
                ran.push(context.name);
            },
            setupFn: async () => ({ contextRunState: {} }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(ran).toEqual(['later']);
        expect(result.data.result.contextNames).toEqual(['later']);
    });

    it('fails before the workflow when the named context is waiting on dependsOnContexts', async () => {
        const ran: string[] = [];
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            contextName: 'later',
            getContextListFn: async () => [
                {
                    name: 'later',
                    variables: {},
                    options: { dependsOnContexts: ['dep'] },
                },
            ],
            workflow: async ({ context }) => {
                ran.push(context.name);
            },
            setupFn: async () => ({ contextRunState: {} }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data.message).toBe(
            'Context "later" is waiting on dependsOnContexts: dep.',
        );
        expect(ran).toEqual([]);
    });
});

describe('runLump input', () => {
    it('fails without a workflow', async () => {
        const result = await runLump({
            projectRoot: tmpdir(),
            baseBranch: 'main',
            branchFn: stubBranchFn,
            getContextListFn: async () => [{ name: 'ctx', variables: {} }],
        } as unknown as Parameters<typeof runLump>[0]);

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data.message).toBe('RunLumpInput needs a workflow.');
    });
});

describe('runLump contextRunStateList', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'run-lump-state-list-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    it('forwards one contextRunState per context from runContextList', async () => {
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            numberOfContextsPerBranch: 2,
            getContextListFn: async () => [
                { name: 'ctx-a', variables: {} },
                { name: 'ctx-b', variables: {} },
            ],
            workflow: async ({ context, contextRunState }) => {
                contextRunState.touchedBy = context.name;
            },
            setupFn: async () => ({ contextRunState: { seeded: true } }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.result.contextNames).toEqual(['ctx-a', 'ctx-b']);
        expect(result.data.result.contextRunStateList).toEqual([
            { seeded: true, touchedBy: 'ctx-a' },
            { seeded: true, touchedBy: 'ctx-b' },
        ]);
    });

    it('returns an empty contextRunStateList when there are no todo contexts', async () => {
        const result = await runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            getContextListFn: async () => [],
            workflow: okWorkflow,
            setupFn: async () => ({ contextRunState: { seeded: true } }),
            teardownFn: async () => undefined,
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: () => 'LUMP:ctx',
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            getKeepHistoryFilePathFn: () => undefined,
        });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.result).toEqual({
            updatedGroupStatusRecord: {
                data: {},
            },
            branchName: '',
            contextNames: [],
            contextRunStateList: [],
        });
    });
});

describe('runLump contextNames (reserved contexts)', () => {
    let projectRoot: string;
    let remoteDir: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'run-lump-reserved-'));
        remoteDir = await mkdtemp(join(tmpdir(), 'run-lump-reserved-remote-'));
        execSync('git init --bare -b main', { cwd: remoteDir, stdio: 'pipe' });
        execSync(
            `git init -b main && git config user.email "t@t.com" && git config user.name "T" && git commit --allow-empty -m init && git remote add origin ${remoteDir} && git push -u origin main`,
            { cwd: projectRoot, stdio: 'pipe' },
        );
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
        await rm(remoteDir, { recursive: true, force: true });
    });

    function finishOnRemote(contextName: string) {
        execSync(`git commit --allow-empty -m "LUMP:${contextName}" && git push origin main`, { cwd: projectRoot, stdio: 'pipe' });
    }

    function reservedRun(input: {
        contextNames: string[];
        contexts: Array<{ name: string; variables: Record<string, string>; options?: { priority?: number; dependsOnContexts?: string[] } }>;
        numberOfContextsPerBranch?: number;
        trigger?: 'cron' | 'run';
        triggers?: string[];
    }) {
        const ran: Array<{ name: string; variables: unknown }> = [];
        const promise = runLump({
            projectRoot,
            baseBranch: 'main',
            branchFn: stubBranchFn,
            contextNames: input.contextNames,
            ...(input.trigger ? { trigger: input.trigger } : {}),
            ...(input.numberOfContextsPerBranch ? { numberOfContextsPerBranch: input.numberOfContextsPerBranch } : {}),
            getContextListFn: async ({ trigger }) => {
                input.triggers?.push(trigger);
                return input.contexts;
            },
            workflow: async ({ context }) => {
                ran.push({ name: context.name, variables: context.variables });
            },
            gitAddCommitFn: () => success('echo git-add-commit'),
            gitPushFn: () => success('echo git-push'),
            gitCommitMessageFn: ({ context }) => `LUMP:${context.name}`,
            setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
            teardownWorkspaceFn: async () => '',
            refreshRemoteTrackingRefsFn: async () => success(undefined),
        });
        return { promise, ran };
    }

    it('runs exactly the reserved contexts still toDo, in reserved order, with current variables', async () => {
        const { promise, ran } = reservedRun({
            contextNames: ['b', 'a'],
            contexts: [
                { name: 'a', variables: { v: 'a-now' }, options: { priority: 0 } },
                { name: 'b', variables: { v: 'b-now' }, options: { priority: 9 } },
                { name: 'c', variables: {}, options: { priority: -1 } },
            ],
        });
        const result = await promise;
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(ran).toEqual([
            { name: 'b', variables: { v: 'b-now' } },
            { name: 'a', variables: { v: 'a-now' } },
        ]);
        expect(result.data.result.contextNames).toEqual(['b', 'a']);
        expect(result.data.result.droppedContexts).toEqual([]);
    });

    it('drops a finished, a missing and a blocked context with a reason', async () => {
        finishOnRemote('done');
        const { promise, ran } = reservedRun({
            contextNames: ['done', 'gone', 'blocked', 'ok'],
            contexts: [
                { name: 'done', variables: {} },
                { name: 'blocked', variables: {}, options: { dependsOnContexts: ['dep'] } },
                { name: 'dep', variables: {} },
                { name: 'ok', variables: {} },
            ],
        });
        const result = await promise;
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(ran.map((r) => r.name)).toEqual(['ok']);
        expect(result.data.result.droppedContexts).toEqual([
            { name: 'done', reason: 'Context "done" is not toDo (it is finished).' },
            { name: 'gone', reason: 'Context "gone" is not in the context list.' },
            { name: 'blocked', reason: 'Context "blocked" is waiting on dependsOnContexts: dep.' },
        ]);
    });

    it('returns an empty result when every reserved context is dropped', async () => {
        finishOnRemote('a');
        const { promise, ran } = reservedRun({ contextNames: ['a'], contexts: [{ name: 'a', variables: {} }] });
        const result = await promise;
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(ran).toEqual([]);
        expect(result.data.result.contextNames).toEqual([]);
        expect(result.data.result.contextResults).toBeUndefined();
        expect(result.data.result.droppedContexts).toEqual([
            { name: 'a', reason: 'Context "a" is not toDo (it is finished).' },
        ]);
    });

    it('ignores numberOfContextsPerBranch', async () => {
        const { promise, ran } = reservedRun({
            contextNames: ['a', 'b', 'c'],
            numberOfContextsPerBranch: 1,
            contexts: [
                { name: 'a', variables: {} },
                { name: 'b', variables: {} },
                { name: 'c', variables: {} },
            ],
        });
        expect((await promise).success).toBe(true);
        expect(ran.map((r) => r.name)).toEqual(['a', 'b', 'c']);
    });

    it('passes trigger to getContextListFn (default run)', async () => {
        const triggers: string[] = [];
        const contexts = [{ name: 'a', variables: {} }];
        await reservedRun({ contextNames: ['a'], contexts, triggers }).promise;
        await reservedRun({ contextNames: ['a'], contexts, triggers, trigger: 'cron' }).promise;
        expect(triggers).toEqual(['run', 'cron']);
    });
});
