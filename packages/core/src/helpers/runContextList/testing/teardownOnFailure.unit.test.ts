import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { WorkflowFn } from '../../../types';
import { success } from '../../../utils';
import { runContextList, type RunContextListParams } from '../main';
import {
    capturingLogger,
    contextListParams,
    initTestGitRepo,
    recordingGitFns,
    throwingWorkflow,
} from './testHelpers';

describe('runContextList teardown on failure (F/W/G/O/M/N)', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'teardown-on-failure-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    /** Records teardownFn, git and workspace teardown calls into `events`. */
    function recorded(input: {
        events: string[];
        teardownThrows?: boolean;
        teardownWorkspaceCommand?: string;
        overrides?: Partial<RunContextListParams>;
    }) {
        const { events, teardownThrows = false, teardownWorkspaceCommand = '', overrides = {} } = input;
        return contextListParams(projectRoot, {
            ...recordingGitFns(events),
            teardownFn: async ({ currentContextIndex }) => {
                events.push(`teardownFn:${currentContextIndex}`);
                if (teardownThrows) throw new Error('teardown boom');
            },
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

    it('F1: teardownFn throws on success path — logged, git and workspace teardown still run', async () => {
        const events: string[] = [];
        const errorCalls: string[] = [];

        const result = await runContextList(recorded({
            events,
            teardownThrows: true,
            overrides: { logger: capturingLogger(errorCalls) },
        }));

        expect(result.success).toBe(true);
        expect(events).toEqual(['teardownFn:0', 'gitAddCommit', 'gitPush', 'teardownWorkspaceFn']);
        expect(errorCalls.some((message) => /teardown/i.test(message) && /boom/i.test(message))).toBe(true);
    });

    it('F2: teardownFn throws after the workflow threw — reason stays workflowThrew', async () => {
        const events: string[] = [];
        const errorCalls: string[] = [];

        const result = await runContextList(recorded({
            events,
            teardownThrows: true,
            overrides: { workflow: throwingWorkflow, logger: capturingLogger(errorCalls) },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('workflowThrew');
            expect(result.data.message).toBe('workflow boom');
            expect(result.data.contextResults?.[0]?.outcome).toBe('failed');
        }
        expect(events).toEqual(['teardownFn:0', 'teardownWorkspaceFn']);
        expect(errorCalls.some((message) => /teardown/i.test(message) && /boom/i.test(message))).toBe(true);
    });

    it('F3: an aborted workflow still runs teardownFn and workspace teardown — reason stepWalkFailed', async () => {
        const events: string[] = [];
        const controller = new AbortController();

        const result = await runContextList(recorded({
            events,
            overrides: {
                signal: controller.signal,
                workflow: async ({ shell }) => {
                    controller.abort();
                    await shell('echo never');
                },
            },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('stepWalkFailed');
            expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
        }
        expect(events).toEqual(['teardownFn:0', 'teardownWorkspaceFn']);
    });

    it('N1: push false runs teardown, skips git — reason workflowNotPushed', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { workflow: async () => ({ push: false, message: 'not yet' }) },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('workflowNotPushed');
            expect(result.data.message).toBe('not yet');
            expect(result.data.contextResults?.[0]?.outcome).toBe('notPushed');
        }
        expect(events).toEqual(['teardownFn:0', 'teardownWorkspaceFn']);
    });

    it('W1: successful workflow + failing workspace teardown → workspaceTeardownFailed after push', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({ events, teardownWorkspaceCommand: 'exit 1' }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.message).toMatch(/teardown/i);
            expect(result.data.reason).toBe('workspaceTeardownFailed');
        }
        expect(events).toEqual(['teardownFn:0', 'gitAddCommit', 'gitPush', 'teardownWorkspaceFn']);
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
        expect(events).toEqual(['teardownFn:0', 'teardownWorkspaceFn']);
        expect(errorCalls.some((message) => /teardown workspace/i.test(message))).toBe(true);
    });

    it('W3: soft teardownFn error + failing workspace teardown → workspaceTeardownFailed', async () => {
        const events: string[] = [];
        const errorCalls: string[] = [];

        const result = await runContextList(recorded({
            events,
            teardownThrows: true,
            teardownWorkspaceCommand: 'exit 1',
            overrides: { logger: capturingLogger(errorCalls) },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.data.reason).toBe('workspaceTeardownFailed');
        }
        expect(events).toEqual(['teardownFn:0', 'gitAddCommit', 'gitPush', 'teardownWorkspaceFn']);
        expect(errorCalls.some((message) => /teardown/i.test(message) && /boom/i.test(message))).toBe(true);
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
        expect(events).toEqual(['teardownFn:0', 'gitAddCommit', 'teardownWorkspaceFn']);
    });

    it('O1: single context success order — workflow → teardownFn → git → push → workspace teardown', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { workflow: walkingWorkflow(events) },
        }));

        expect(result.success).toBe(true);
        expect(events).toEqual([
            'walk:ctx',
            'teardownFn:0',
            'gitAddCommit',
            'gitPush',
            'teardownWorkspaceFn',
        ]);
    });

    it('O2: two contexts success order — per-context teardown+git, then push, then workspace teardown', async () => {
        const events: string[] = [];

        const result = await runContextList(recorded({
            events,
            overrides: { contextList: twoContexts, workflow: walkingWorkflow(events) },
        }));

        expect(result.success).toBe(true);
        expect(events).toEqual([
            'walk:ctx-a',
            'teardownFn:0',
            'gitAddCommit',
            'walk:ctx-b',
            'teardownFn:1',
            'gitAddCommit',
            'gitPush',
            'teardownWorkspaceFn',
        ]);
    });

    it('M1: first context OK, second workflow throws — teardown both, git only first, no push', async () => {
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
            'teardownFn:0',
            'gitAddCommit',
            'walk:ctx-b',
            'teardownFn:1',
            'teardownWorkspaceFn',
        ]);
    });
});
