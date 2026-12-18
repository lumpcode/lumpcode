import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, access, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { load as loadYaml } from 'js-yaml';

import type {
    CommandOutputEvent,
    ContextResult,
    Logger,
    ShellResult,
    WorkflowInput,
} from '../../../types';
import { failure, success } from '../../../utils';
import { runContextList } from '../main';
import {
    capturingLogger,
    contextListParams,
    initTestGitRepo,
    shellWorkflow,
} from './testHelpers';

async function loadHistoryEntries(historyPath: string) {
    return loadYaml(await readFile(historyPath, 'utf-8')) as Array<Record<string, unknown>>;
}

function infoLogger(infoCalls: string[]): Logger {
    const logger: Logger = {
        error: () => {},
        warn: () => {},
        info: (message) => {
            infoCalls.push(message);
        },
        verbose: () => {},
        child: () => logger,
    };
    return logger;
}

const twoContexts = [
    { name: 'ctx-a', variables: {} },
    { name: 'ctx-b', variables: {} },
];

describe('runContextList', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'run-context-list-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    describe('keepHistory', () => {
        it('creates nested parent directories and appends shell and workflow entries', async () => {
            const historyPath = join(projectRoot, '.lumpcode', 'lumps', 'myLump', 'history', 'nested', 'ctx.yaml');
            const result = await runContextList(contextListParams(projectRoot, {
                getKeepHistoryFilePathFn: () => historyPath,
                workflow: async ({ shell }) => {
                    await shell('echo first');
                    await shell('echo second');
                    return { message: 'done', variables: { stepOnly: 1 } };
                },
            }));
            expect(result.success).toBe(true);

            const history = await loadHistoryEntries(historyPath);
            expect(history.map((entry) => entry.kind)).toEqual(['shell', 'shell', 'workflow']);
            expect(String(history[0]?.commandResult)).toContain('first');
            expect(history[0]?.commandSucceeded).toBe(true);
            expect(history[2]?.commandResult).toBe('done');
            expect(history[2]?.variables).toEqual({ stepOnly: 1 });
            expect(history[2]?.workflowResult).toEqual({
                succeeded: true,
                push: true,
                message: 'done',
                variables: { stepOnly: 1 },
            });
        });

        it('records a thrown workflow as a failed workflow entry', async () => {
            const historyPath = join(projectRoot, 'history', 'ctx.yaml');
            const result = await runContextList(contextListParams(projectRoot, {
                getKeepHistoryFilePathFn: () => historyPath,
                workflow: async () => {
                    throw new Error('broke');
                },
            }));
            expect(result.success).toBe(false);

            const history = await loadHistoryEntries(historyPath);
            expect(history).toHaveLength(1);
            expect(history[0]).toMatchObject({ kind: 'workflow', commandSucceeded: false, commandResult: 'broke' });
        });

        it('does not create a history file when getKeepHistoryFilePathFn returns undefined', async () => {
            const historyPath = join(projectRoot, 'history', 'ctx.yaml');
            const result = await runContextList(contextListParams(projectRoot));
            expect(result.success).toBe(true);

            await expect(access(historyPath)).rejects.toThrow();
        });

        it('keeps running when appending to invalid YAML', async () => {
            const historyPath = join(projectRoot, 'history', 'ctx.yaml');
            await mkdir(dirname(historyPath), { recursive: true });
            await writeFile(historyPath, '{{invalid', 'utf-8');

            const warn = vi.fn();
            const logger: Logger = {
                error: vi.fn(),
                warn,
                info: vi.fn(),
                verbose: vi.fn(),
                child: () => logger,
            };

            const result = await runContextList(contextListParams(projectRoot, {
                getKeepHistoryFilePathFn: () => historyPath,
                workflow: async () => undefined,
                logger,
            }));

            expect(result.success).toBe(true);
            expect(warn).toHaveBeenCalledOnce();
            expect(warn.mock.calls[0]?.[0]).toContain(historyPath);
            await expect(readFile(historyPath, 'utf-8')).resolves.toBe('{{invalid');
        });
    });

    describe('workflow input and context loop', () => {
        it('passes context, variables and the workspace to the workflow', async () => {
            const workspacePath = join(projectRoot, 'ws');
            const seen: Array<Pick<WorkflowInput, 'context' | 'lumpVariables' | 'projectRoot' | 'workspacePath'>> = [];
            let pwd: ShellResult | undefined;

            const result = await runContextList(contextListParams(projectRoot, {
                lumpVariables: { model: 'auto' },
                contextList: [{ name: 'ctx', variables: { file: 'a.ts' } }],
                setupWorkspaceFn: async () => ({ command: `mkdir "${workspacePath}"`, workspacePath }),
                workflow: async ({ context, lumpVariables, projectRoot: root, workspacePath: ws, shell }) => {
                    seen.push({ context, lumpVariables, projectRoot: root, workspacePath: ws });
                    pwd = await shell('pwd');
                },
            }));

            expect(result.success).toBe(true);
            expect(seen).toEqual([{
                context: { name: 'ctx', variables: { file: 'a.ts' } },
                lumpVariables: { model: 'auto' },
                projectRoot,
                workspacePath,
            }]);
            expect(pwd?.output.trim().endsWith('/ws')).toBe(true);
        });

        // workflow-once: unskip in the impl stage (once joins the input).
        it.skip('gives the workflow exactly context, lumpVariables, projectRoot, workspacePath, signal, agent, shell, log and once', async () => {
            const keys: string[][] = [];

            const result = await runContextList(contextListParams(projectRoot, {
                workflow: async (input) => {
                    keys.push(Object.keys(input).sort());
                },
            }));

            expect(result.success).toBe(true);
            expect(keys).toEqual([[
                'agent',
                'context',
                'log',
                'lumpVariables',
                'once',
                'projectRoot',
                'shell',
                'signal',
                'workspacePath',
            ]]);
        });

        // workflow-once: unskip in the impl stage.
        it.skip('gives every context of the call one once store: fn runs once, both contexts get its value', async () => {
            let calls = 0;
            const seen: Array<{ context: string; value: { n: number } }> = [];

            const result = await runContextList(contextListParams(projectRoot, {
                contextList: twoContexts,
                workflow: async ({ context, once }) => {
                    seen.push({ context: context.name, value: await once(() => ({ n: ++calls })) });
                },
            }));

            expect(result.success).toBe(true);
            expect(calls).toBe(1);
            expect(seen).toEqual([
                { context: 'ctx-a', value: { n: 1 } },
                { context: 'ctx-b', value: { n: 1 } },
            ]);
            expect(seen[1]?.value).toBe(seen[0]?.value);
        });

        it('calls branchFn with exactly the context list and the lump variables', async () => {
            const branchInputs: unknown[] = [];

            const result = await runContextList(contextListParams(projectRoot, {
                lumpVariables: { model: 'auto' },
                contextList: twoContexts,
                branchFn: async (input) => {
                    branchInputs.push(input);
                    return 'lump/demo/ctx-a';
                },
            }));

            expect(result.success).toBe(true);
            expect(branchInputs).toEqual([{ contextList: twoContexts, lumpVariables: { model: 'auto' } }]);
        });

        it('passes command env overrides to the spawned process', async () => {
            let output = '';
            const result = await runContextList(contextListParams(projectRoot, {
                workflow: async ({ shell }) => {
                    ({ output } = await shell({
                        executable: process.execPath,
                        args: ['-e', 'process.stdout.write(process.env.LUMPCODE_TEST_ENV ?? "")'],
                        env: { LUMPCODE_TEST_ENV: 'from-command' },
                    }));
                },
            }));

            expect(result.success).toBe(true);
            expect(output).toBe('from-command');
        });

        it('logs the active context via logger.info even when verbose is false', async () => {
            const infoCalls: string[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                contextList: [
                    { name: 'first', variables: {} },
                    { name: 'second', variables: {} },
                ],
                workflow: async () => undefined,
                logger: infoLogger(infoCalls),
            }));

            expect(result.success).toBe(true);
            expect(infoCalls).toEqual([
                'Running context "first" (1/2)',
                'Running context "second" (2/2)',
            ]);
        });

        it('runs several contexts on one branch and returns a ContextResult per context', async () => {
            const pushed: ContextResult[][] = [];
            const tornDown: ContextResult[][] = [];

            const result = await runContextList(contextListParams(projectRoot, {
                contextList: twoContexts,
                branchFn: async () => 'lump/demo/two',
                workflow: async ({ context }) => ({
                    succeeded: context.name === 'ctx-a',
                    message: `ran ${context.name}`,
                }),
                gitPushFn: ({ contextResults }) => {
                    pushed.push([...contextResults]);
                    return success('echo git-push');
                },
                teardownWorkspaceFn: async ({ contextResults }) => {
                    tornDown.push([...contextResults]);
                    return '';
                },
            }));

            expect(result.success).toBe(true);
            if (!result.success) return;
            expect(result.data.branchName).toBe('lump/demo/two');
            expect(result.data.contextNames).toEqual(['ctx-a', 'ctx-b']);
            expect(result.data.contextResults).toEqual([
                {
                    context: twoContexts[0],
                    outcome: 'pushed',
                    result: { succeeded: true, push: true, message: 'ran ctx-a' },
                },
                {
                    context: twoContexts[1],
                    outcome: 'pushed',
                    result: { succeeded: false, push: true, message: 'ran ctx-b' },
                },
            ]);
            expect(pushed).toEqual([result.data.contextResults]);
            expect(tornDown).toEqual([result.data.contextResults]);
        });

        it('fails before any context when the setup workspace command fails', async () => {
            const workflow = vi.fn(async () => undefined);
            const result = await runContextList(contextListParams(projectRoot, {
                setupWorkspaceFn: async () => ({ command: 'exit 1', workspacePath: projectRoot }),
                workflow,
            }));

            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.data.message).toMatch(/^Failed to setup the workspace:/);
            }
            expect(workflow).not.toHaveBeenCalled();
        });
    });

    describe('git hooks', () => {
        it('hard-fails add+commit shell exec with gitAddCommitFailed', async () => {
            const errorCalls: string[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                gitAddCommitFn: () => success('git commit --allow-empty -m "fail-test" && exit 1'),
                logger: capturingLogger(errorCalls),
            }));

            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.data.reason).toBe('gitAddCommitFailed');
                expect(result.data.message).toMatch(/^Failed to add and commit for context ctx:/);
            }
            expect(errorCalls.some((message) =>
                message.startsWith('Failed to add and commit for context ctx:'),
            )).toBe(true);
        });

        it.each([
            { label: 'Failure', gitAddCommitFn: () => failure('lock busy'), message: 'Failed to add and commit for context ctx-a: lock busy' },
            { label: 'success("")', gitAddCommitFn: () => success(''), message: 'Failed to add and commit for context ctx-a: empty command string' },
            {
                label: 'a throw',
                gitAddCommitFn: () => {
                    throw new Error('injector boom');
                },
                message: 'Failed to add and commit for context ctx-a: injector boom',
            },
        ])('hard-fails on the first context when gitAddCommitFn returns $label', async ({ gitAddCommitFn, message }) => {
            const ran: string[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                contextList: twoContexts,
                gitAddCommitFn,
                workflow: async ({ context }) => {
                    ran.push(context.name);
                },
            }));

            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.data.reason).toBe('gitAddCommitFailed');
                expect(result.data.message).toBe(message);
            }
            expect(ran).toEqual(['ctx-a']);
        });

        it('treats gitAddCommitFn and gitPushFn success(undefined) as no-ops', async () => {
            const result = await runContextList(contextListParams(projectRoot, {
                gitAddCommitFn: () => success(undefined),
                gitPushFn: () => success(undefined),
            }));

            expect(result.success).toBe(true);
        });

        it('passes gitCommitMessageFn output as commitMessage to gitAddCommitFn', async () => {
            let seenCommitMessage: string | undefined;
            const result = await runContextList(contextListParams(projectRoot, {
                gitAddCommitFn: ({ commitMessage }) => {
                    seenCommitMessage = commitMessage;
                    return success('echo git-add-commit');
                },
                gitCommitMessageFn: () => 'CUSTOM:ctx',
            }));

            expect(result.success).toBe(true);
            expect(seenCommitMessage).toBe('CUSTOM:ctx');
        });

        it.each([
            { label: 'a failing command', gitPushFn: () => success('git push && exit 1') },
            { label: 'Failure', gitPushFn: () => failure('push lock busy') },
            { label: 'success("")', gitPushFn: () => success('') },
            {
                label: 'a throw',
                gitPushFn: () => {
                    throw new Error('push boom');
                },
            },
        ])('logs a push failure ($label) and stays successful', async ({ gitPushFn }) => {
            const errorCalls: string[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                gitPushFn,
                logger: capturingLogger(errorCalls),
            }));

            expect(result.success).toBe(true);
            expect(errorCalls.some((message) => message.includes('git push on branch'))).toBe(true);
        });

        it('commits and pushes when the workflow reports succeeded false', async () => {
            const events: string[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                workflow: async () => ({ succeeded: false, message: 'tests still red' }),
                gitAddCommitFn: () => {
                    events.push('gitAddCommit');
                    return success('echo git-add-commit');
                },
                gitPushFn: () => {
                    events.push('gitPush');
                    return success('echo git-push');
                },
            }));

            expect(result.success).toBe(true);
            expect(events).toEqual(['gitAddCommit', 'gitPush']);
        });
    });

    describe('setupWorkspaceFn.afterExec', () => {
        it('invokes afterExec after successful setup exec', async () => {
            const hookCalls: Array<{ workspacePath: string }> = [];
            const branchWorkspacePath = join(projectRoot, 'branch-ws');

            const result = await runContextList(contextListParams(projectRoot, {
                setupWorkspaceFn: async () => ({
                    command: `mkdir "${branchWorkspacePath}"`,
                    workspacePath: branchWorkspacePath,
                    afterExec: async (input) => {
                        hookCalls.push(input);
                    },
                }),
            }));

            expect(result.success).toBe(true);
            expect(hookCalls).toEqual([{ workspacePath: branchWorkspacePath }]);
        });

        it.each([
            { label: 'setup exec fails', command: 'exit 1', succeeds: false },
            { label: 'setup command is empty', command: '', succeeds: true },
        ])('does not invoke afterExec when $label', async ({ command, succeeds }) => {
            const hookCalls: string[] = [];

            const result = await runContextList(contextListParams(projectRoot, {
                setupWorkspaceFn: async () => ({
                    command,
                    workspacePath: projectRoot,
                    afterExec: async () => {
                        hookCalls.push('called');
                    },
                }),
            }));

            expect(result.success).toBe(succeeds);
            expect(hookCalls).toEqual([]);
        });
    });

    describe('output events', () => {
        it('emits the shell call events, then workflowEnd with the normalized result', async () => {
            const events: CommandOutputEvent[] = [];
            const result = await runContextList(contextListParams(projectRoot, {
                workflow: async ({ shell }) => {
                    await shell('echo ok', { label: 'say ok' });
                    return { message: 'finished' };
                },
                onCommandOutput: (event) => {
                    events.push(event);
                },
            }));

            expect(result.success).toBe(true);
            expect(events.map((event) => event.kind)).toEqual(['start', 'chunk', 'end', 'workflowEnd']);
            expect(events[0]).toMatchObject({ kind: 'start', callKind: 'shell', label: 'say ok' });
            expect(events[2]).toMatchObject({ kind: 'end', succeeded: true, exitCode: 0 });
            expect(events[3]).toEqual({
                kind: 'workflowEnd',
                contextName: 'ctx',
                result: { succeeded: true, push: true, message: 'finished' },
            });
        });

        it('emits workflowEnd with the thrown message', async () => {
            const events: CommandOutputEvent[] = [];
            await runContextList(contextListParams(projectRoot, {
                workflow: async () => {
                    throw new Error('nope');
                },
                onCommandOutput: (event) => {
                    events.push(event);
                },
            }));

            expect(events).toEqual([{
                kind: 'workflowEnd',
                contextName: 'ctx',
                result: { succeeded: false, push: false, message: 'nope' },
            }]);
        });
    });

    describe('context trace', () => {
        it('carries the variables each workflow returned in its contextResults entry, absent when none', async () => {
            const result = await runContextList(contextListParams(projectRoot, {
                contextList: twoContexts,
                workflow: async ({ context }) => (
                    context.name === 'ctx-a' ? { variables: { seen: context.name } } : undefined
                ),
            }));

            expect(result.success).toBe(true);
            if (!result.success) return;
            expect(result.data.contextResults).toEqual([
                {
                    context: twoContexts[0],
                    outcome: 'pushed',
                    result: { succeeded: true, push: true, variables: { seen: 'ctx-a' } },
                },
                {
                    context: twoContexts[1],
                    outcome: 'pushed',
                    result: { succeeded: true, push: true },
                },
            ]);
        });

        it('returns exactly branchName, contextNames and contextResults on success', async () => {
            const result = await runContextList(contextListParams(projectRoot, {
                contextList: twoContexts,
                workflow: async ({ context }) => ({ variables: { seen: context.name } }),
            }));

            expect(result.success).toBe(true);
            if (!result.success) return;
            expect(Object.keys(result.data).sort()).toEqual(['branchName', 'contextNames', 'contextResults']);
            expect(result.data.contextResults.map((entry) => entry.result.variables)).toEqual([
                { seen: 'ctx-a' },
                { seen: 'ctx-b' },
            ]);
        });
    });
});
