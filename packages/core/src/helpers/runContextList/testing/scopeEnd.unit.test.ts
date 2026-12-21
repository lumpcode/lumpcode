import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { Agent, CreateAgentInput, Logger, WorkflowFn } from '../../../types';
import { runContextList } from '../main';
import type { RunContextListParams } from '../main';
import { contextListParams, initTestGitRepo, recordingGitFns } from './testHelpers';

/** A host agent that only registers scope-end callbacks; `events` gets their runs. */
function scopeAgent(events: string[], callbacks: Array<() => Promise<void>>): RunContextListParams['createAgent'] {
    return (input: CreateAgentInput) => {
        for (const callback of callbacks) input.onScopeEnd(callback);
        input.onScopeEnd(async () => {
            events.push('scopeEnd');
        });
        return {} as Agent;
    };
}

function abortError(): Error {
    const error = new Error('Process aborted');
    error.name = 'AbortError';
    return error;
}

/** Settles when the workflow's signal aborts, as an in-flight agent call would. */
const waitForAbort: WorkflowFn = ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
});

describe('runContextList scope end', () => {
    let projectRoot: string;
    let events: string[];

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'workflow-scope-end-'));
        initTestGitRepo(projectRoot);
        events = [];
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    function run(overrides: Partial<RunContextListParams>, callbacks: Array<() => Promise<void>> = []) {
        return runContextList(contextListParams(projectRoot, {
            ...recordingGitFns(events),
            createAgent: scopeAgent(events, callbacks),
            ...overrides,
        }));
    }

    it('ends the scope once after a returning workflow, before the commit', async () => {
        const result = await run({ workflow: async () => { events.push('workflow'); } });

        expect(result.success).toBe(true);
        expect(events).toEqual(['workflow', 'scopeEnd', 'gitAddCommit', 'gitPush']);
    });

    it('ends the scope after a throwing workflow', async () => {
        const result = await run({ workflow: async () => { throw new Error('workflow boom'); } });

        expect(result.success).toBe(false);
        expect(events).toEqual(['scopeEnd']);
    });

    it('ends the scope after a push: false workflow, before the discard', async () => {
        await run({ workflow: async () => ({ push: false }) });

        expect(events).toEqual(['scopeEnd', 'gitDiscard']);
    });

    it('ends the scope after an aborted workflow', async () => {
        const controller = new AbortController();
        const resultPromise = run({
            signal: controller.signal,
            workflow: async (input) => {
                setTimeout(() => controller.abort(), 20);
                return waitForAbort(input);
            },
        });

        const result = await resultPromise;
        expect(result.success).toBe(false);
        expect(events).toEqual(['scopeEnd']);
    });

    it('ends the scope after a timed-out workflow', async () => {
        const result = await run({ timeoutMillis: 50, workflow: waitForAbort });

        expect(result.success).toBe(false);
        expect(events).toEqual(['scopeEnd']);
    });

    it('logs a throwing callback, runs the next one, and still commits', async () => {
        const warnings: string[] = [];
        const logger: Logger = {
            error: () => {},
            warn: (message: string) => { warnings.push(message); },
            info: () => {},
            verbose: () => {},
            child: () => logger,
        };
        const result = await run({ logger }, [async () => {
            events.push('failing');
            throw new Error('deletion boom');
        }]);

        expect(result.success).toBe(true);
        expect(events).toEqual(['failing', 'scopeEnd', 'gitAddCommit', 'gitPush']);
        expect(warnings).toEqual([expect.stringContaining('deletion boom')]);
    });
});
