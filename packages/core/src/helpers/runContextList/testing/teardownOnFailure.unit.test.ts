import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { WorkflowFn } from '../../../types';
import { failure, success } from '../../../utils';
import { runContextList, type RunContextListParams } from '../main';
import {
    capturingLogger,
    contextListParams,
    initTestGitRepo,
    recordingGitFns,
    throwingWorkflow,
} from './testHelpers';

describe('runContextList teardown on failure (W/G/O/M/N)', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'teardown-on-failure-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    /** Records git and workspace teardown calls into `events`. */
    function recorded(input: {
        events: string[];
        teardownWorkspaceCommand?: string;
        overrides?: Partial<RunContextListParams>;
    }) {
        const { events, teardownWorkspaceCommand = '', overrides = {} } = input;
        return contextListParams(projectRoot, {
            ...recordingGitFns(events),
            teardownWorkspaceFn: async () => {
                events.push('teardownWorkspaceFn');
                return teardownWorkspaceCommand;
            },
            ...overrides,
        });
    }

    const walkingWorkflow = (events: string[], throwFor?: string): WorkflowFn => async ({ context }) => {
        events.push(`walk:${context.name}`);
        if (context.name === throwFor) throw new Error(`boom in ${context.name}`);
    };

    const twoContexts = [
        { name: 'ctx-a', variables: {} },
        { name: 'ctx-b', variables: {} },
    ];

    // push-per-context: unskip in the impl stage.
    it.skip('N1: push false runs the discard, no add+commit, no push, workspace teardown — success, outcome notPushed', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: {
                workflow: async () => {
                    events.push('workflow');
                    return { push: false, message: 'not yet' };
                },
            },
        }));

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.contextResults[0]).toMatchObject({
            outcome: 'notPushed',
            result: { push: false, message: 'not yet' },
        });
        expect(events).toEqual(['workflow', 'gitDiscard', 'teardownWorkspaceFn']);
    });

    it.skip('N2: a discard failure stops the branch, still runs workspace teardown — reason gitDiscardFailed', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: {
                contextList: twoContexts,
                workflow: async ({ context }) => {
                    events.push(`walk:${context.name}`);
                    return { push: false };
                },
                gitDiscardFn: () => {
                    events.push('gitDiscard');
                    return failure('reset refused');
                },
            } as Partial<RunContextListParams>,
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('gitDiscardFailed');
        }
        expect(events).toEqual(['walk:ctx-a', 'gitDiscard', 'teardownWorkspaceFn']);
    });

    it('W1: successful workflow + failing workspace teardown → workspaceTeardownFailed after push', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({ events, teardownWorkspaceCommand: 'exit 1' }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(/teardown/i);
            expect(result.data.reason).toBe('workspaceTeardownFailed');
        }
        expect(events).toEqual(['gitAddCommit', 'gitPush', 'teardownWorkspaceFn']);
    });

    it('W2: workflow threw then workspace teardown also fails — reason stays workflowThrew', async () => {
        const events: string[] = [];
        const errorCalls: string[] = [];

        const result = await runContextList(recorded({
            events,
            teardownWorkspaceCommand: 'exit 1',
            overrides: { workflow: throwingWorkflow, logger: capturingLogger(errorCalls) },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('workflowThrew');
        }
        expect(events).toEqual(['teardownWorkspaceFn']);
        expect(errorCalls.some((message) => /teardown workspace/i.test(message))).toBe(true);
    });

    it('G1: git add+commit failure after a successful workflow still runs teardownWorkspaceFn', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: {
                gitAddCommitFn: () => {
                    events.push('gitAddCommit');
                    return success('exit 1');
                },
            },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(/Failed to add and commit for context ctx/i);
            expect(result.data.reason).toBe('gitAddCommitFailed');
        }
        expect(events).toEqual(['gitAddCommit', 'teardownWorkspaceFn']);
    });

    it('O1: single context success order — workflow → git → push → workspace teardown', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { workflow: walkingWorkflow(events) },
        }));

        expect(result.success).toBe(true);
        expect(events).toEqual([
            'walk:ctx',
            'gitAddCommit',
            'gitPush',
            'teardownWorkspaceFn',
        ]);
    });

    it('O2: two contexts success order — per-context workflow then git, then push, then workspace teardown', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { contextList: twoContexts, workflow: walkingWorkflow(events) },
        }));

        expect(result.success).toBe(true);
        expect(events).toEqual([
            'walk:ctx-a',
            'gitAddCommit',
            'walk:ctx-b',
            'gitAddCommit',
            'gitPush',
            'teardownWorkspaceFn',
        ]);
    });

    it('M1: first context OK, second workflow throws — git only first, no push', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { contextList: twoContexts, workflow: walkingWorkflow(events, 'ctx-b') },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('workflowThrew');
            expect(result.data.contextResults?.map((entry) => entry.outcome)).toEqual(['pushed', 'failed']);
        }
        expect(events).toEqual([
            'walk:ctx-a',
            'gitAddCommit',
            'walk:ctx-b',
            'teardownWorkspaceFn',
        ]);
    });
});
